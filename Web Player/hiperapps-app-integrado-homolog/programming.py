"""Agenda persistente e gravação opcional de transmissões autorizadas."""
from __future__ import annotations

import hashlib
import os
import secrets
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import catalog

_processes: dict[str, subprocess.Popen] = {}
_process_lock = threading.Lock()
_worker_lock = threading.Lock()
_worker_started = False
_DB_PATH: str | None = None

_SCHEMA = """
CREATE TABLE IF NOT EXISTS schedules(
    id TEXT PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    item_uid TEXT NOT NULL,
    channel TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    start_ts INTEGER NOT NULL,
    stop_ts INTEGER NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('reminder','record')),
    status TEXT NOT NULL DEFAULT 'scheduled',
    created_ts INTEGER NOT NULL,
    updated_ts INTEGER NOT NULL,
    recording_file TEXT,
    error TEXT,
    UNIQUE(device_id, playlist_id, item_uid, start_ts, mode)
);
CREATE INDEX IF NOT EXISTS schedules_device_start ON schedules(device_id,start_ts);
CREATE INDEX IF NOT EXISTS schedules_worker ON schedules(mode,status,start_ts);
CREATE TABLE IF NOT EXISTS recording_tickets(
    token_hash TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    expires_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS recording_tickets_expiry ON recording_tickets(expires_ts);
CREATE TABLE IF NOT EXISTS vod_reminders(
 id TEXT PRIMARY KEY,device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,item_uid TEXT NOT NULL,title TEXT NOT NULL,
 starts_ts INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'scheduled',created_ts INTEGER NOT NULL,
 UNIQUE(device_id,playlist_id,item_uid,starts_ts));
CREATE INDEX IF NOT EXISTS vod_reminders_due ON vod_reminders(device_id,status,starts_ts);
"""


class ScheduleError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


def ensure_schema(db: sqlite3.Connection) -> None:
    db.executescript(_SCHEMA)


def configure(db_path: str) -> None:
    global _DB_PATH
    _DB_PATH = str(db_path)


def _recordings_dir() -> Path:
    db_path = Path(_DB_PATH or os.getenv("HIPER_DB", "data/hiperapps.sqlite")).expanduser()
    return Path(os.getenv("HIPER_RECORDINGS_DIR", str(db_path.parent / "recordings"))).expanduser()


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(maximum, value))


def _recording_config() -> tuple[bool, str, str | None, set[str]]:
    enabled = os.getenv("HIPER_RECORDING_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")
    ffmpeg = shutil.which("ffmpeg")
    hosts = {
        item.strip().lower().rstrip(".")
        for item in os.getenv("HIPER_RECORDING_ALLOWED_HOSTS", "").split(",")
        if item.strip()
    }
    if not enabled:
        return False, "A gravação automática ainda não foi habilitada no servidor.", ffmpeg, hosts
    if not ffmpeg:
        return False, "FFmpeg não está instalado no servidor.", ffmpeg, hosts
    if not hosts:
        return False, "Configure os domínios autorizados para gravação no servidor.", ffmpeg, hosts
    return True, "Gravação automática disponível para as origens autorizadas.", ffmpeg, hosts


def _public(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "playlist": row["playlist_id"],
        "item_id": row["item_uid"],
        "channel": row["channel"],
        "title": row["title"],
        "description": row["description"],
        "start": row["start_ts"],
        "stop": row["stop_ts"],
        "mode": row["mode"],
        "status": row["status"],
        "error": row["error"],
        "recording_ready": row["status"] == "completed" and bool(row["recording_file"]),
    }


def _active_playlist(db: sqlite3.Connection, device: sqlite3.Row) -> sqlite3.Row:
    playlist = db.execute(
        "SELECT * FROM playlists WHERE id=? AND device_id=?",
        (device["active_list"], device["id"]),
    ).fetchone()
    if not playlist:
        raise ScheduleError(409, "Selecione uma playlist antes de agendar uma programação.")
    if playlist["expires"]:
        try:
            expiry = datetime.fromisoformat(playlist["expires"].replace("Z", "+00:00"))
            if expiry.tzinfo is None:
                expiry = expiry.replace(tzinfo=timezone.utc)
            if expiry.timestamp() <= time.time():
                raise ScheduleError(403, "A playlist está expirada.")
        except ValueError:
            raise ScheduleError(400, "A validade da playlist está inválida.")
    return playlist


def _item_and_event(db: sqlite3.Connection, playlist: sqlite3.Row, item_id: str, start: int, stop: int):
    state = db.execute("SELECT generation,status FROM cat_state WHERE playlist=?", (playlist["id"],)).fetchone()
    if not state or not state["generation"] or state["status"] != "ready":
        raise ScheduleError(409, "O guia ainda está sendo preparado. Tente novamente em instantes.")
    item = db.execute(
        "SELECT * FROM cat_item WHERE playlist=? AND generation=? AND uid=? LIMIT 1",
        (playlist["id"], state["generation"], item_id),
    ).fetchone()
    if not item:
        raise ScheduleError(404, "Canal não encontrado na playlist atual.")
    if item["kind"] != "live":
        raise ScheduleError(400, "O agendamento pelo EPG está disponível para canais ao vivo.")
    event = db.execute(
        """SELECT start,stop,title,description FROM cat_epg
           WHERE playlist=? AND generation=? AND channel IN (?,?) AND start=? AND stop=?
           ORDER BY typeof(channel) DESC LIMIT 1""",
        (playlist["id"], state["generation"], item["channel"], catalog.short_key(item_id), start, stop),
    ).fetchone()
    if not event:
        raise ScheduleError(409, "Esse horário não corresponde mais ao guia atualizado. Atualize o EPG.")
    return item, event


def route(db: sqlite3.Connection, device: sqlite3.Row, method: str, path: str, data: dict):
    if path == "/api/schedules/due" and method == "GET":
        now = int(time.time())
        rows = db.execute("""SELECT id,channel,title,start_ts AS start FROM schedules
            WHERE device_id=? AND mode='reminder' AND status='scheduled'
            AND start_ts>? AND start_ts<=? ORDER BY start_ts""",(device["id"],now-90,now))
        return {"items":[dict(row) for row in rows]}

    if path == "/api/schedules" and method == "GET":
        enabled, reason, _ffmpeg, _hosts = _recording_config()
        current = int(time.time())
        rows = db.execute(
            """SELECT * FROM schedules WHERE device_id=? AND start_ts>=?
               ORDER BY start_ts LIMIT 250""",
            (device["id"], current - 7 * 86400),
        ).fetchall()
        items = []
        for row in rows:
            item = _public(row)
            state = db.execute("SELECT generation FROM cat_state WHERE playlist=?", (row["playlist_id"],)).fetchone()
            try:
                media = db.execute("SELECT logo FROM cat_item WHERE playlist=? AND generation=? AND uid=? ORDER BY pos LIMIT 1",
                    (row["playlist_id"], state["generation"] if state else "", row["item_uid"])).fetchone()
                item["media"] = media["logo"] if media else ""
            except sqlite3.OperationalError:
                item["media"] = ""
            item["content_kind"] = "live"
            items.append(item)
        vod = db.execute(
            """SELECT * FROM vod_reminders WHERE device_id=? AND starts_ts>=?
               ORDER BY starts_ts LIMIT 250""", (device["id"], current - 7 * 86400)).fetchall()
        for row in vod:
            state = db.execute("SELECT generation FROM cat_state WHERE playlist=?", (row["playlist_id"],)).fetchone()
            try:
                media = db.execute("SELECT logo,kind FROM cat_item WHERE playlist=? AND generation=? AND uid=? ORDER BY pos LIMIT 1",
                    (row["playlist_id"], state["generation"] if state else "", row["item_uid"])).fetchone()
            except sqlite3.OperationalError:
                media = None
            items.append({"id":row["id"],"playlist":row["playlist_id"],"item_id":row["item_uid"],
                "channel":"Filme / Série","title":row["title"],"description":"","start":row["starts_ts"],
                "stop":row["starts_ts"],"mode":"reminder","status":row["status"],"error":None,
                "recording_ready":False,"media":media["logo"] if media else "",
                "content_kind":media["kind"] if media else "films"})
        items.sort(key=lambda x: (x["start"], x["title"]))
        return {"items": items[:400], "recording_available": enabled, "recording_reason": reason}

    if path == "/api/schedules" and method == "POST":
        playlist = _active_playlist(db, device)
        item_id = data.get("item_id")
        if not isinstance(item_id, str) or not item_id or len(item_id) > 128:
            raise ScheduleError(400, "Identificador do canal inválido.")
        try:
            start, stop = int(data.get("start")), int(data.get("stop"))
        except (TypeError, ValueError):
            raise ScheduleError(400, "Horário da programação inválido.")
        current = int(time.time())
        if start < current + 15 or start > current + 90 * 86400 or stop <= start or stop - start > 6 * 3600:
            raise ScheduleError(400, "Escolha um programa entre os próximos 90 dias, com duração de até 6 horas.")
        mode = data.get("mode", "reminder")
        if mode not in ("reminder", "record"):
            raise ScheduleError(400, "Tipo de agendamento inválido.")
        item, event = _item_and_event(db, playlist, item_id, start, stop)
        if mode == "record":
            enabled, reason, _ffmpeg, hosts = _recording_config()
            if not enabled:
                raise ScheduleError(409, reason)
            try:
                catalog.safe_url(item["url"])
            except catalog.SourceError as exc:
                raise ScheduleError(400, str(exc)) from exc
            host = (urlsplit(item["url"]).hostname or "").lower().rstrip(".")
            if host not in hosts:
                raise ScheduleError(403, "A origem deste canal não está na lista de domínios autorizados para gravação.")
        existing = db.execute(
            """SELECT * FROM schedules WHERE device_id=? AND playlist_id=? AND item_uid=?
               AND start_ts=? AND mode=?""",
            (device["id"], playlist["id"], item_id, start, mode),
        ).fetchone()
        if not existing:
            active_count = db.execute(
                "SELECT COUNT(*) FROM schedules WHERE device_id=? AND status IN ('scheduled','recording') AND stop_ts>?",
                (device["id"], current),
            ).fetchone()[0]
            if active_count >= 100:
                raise ScheduleError(429, "Você atingiu o limite de 100 programações ativas neste dispositivo.")
        if existing:
            if existing["status"] in ("cancelled", "failed"):
                db.execute(
                    """UPDATE schedules SET status='scheduled',title=?,description=?,channel=?,stop_ts=?,
                       error=NULL,recording_file=NULL,updated_ts=? WHERE id=?""",
                    (event["title"], event["description"] or "", item["name"], stop, current, existing["id"]),
                )
                existing = db.execute("SELECT * FROM schedules WHERE id=?", (existing["id"],)).fetchone()
            return {"ok": True, "item": _public(existing)}
        ident = secrets.token_urlsafe(18)
        db.execute(
            """INSERT INTO schedules
               (id,device_id,playlist_id,item_uid,channel,title,description,start_ts,stop_ts,mode,status,created_ts,updated_ts)
               VALUES(?,?,?,?,?,?,?,?,?,?,'scheduled',?,?)""",
            (ident, device["id"], playlist["id"], item_id, item["name"], event["title"],
             event["description"] or "", start, stop, mode, current, current),
        )
        row = db.execute("SELECT * FROM schedules WHERE id=?", (ident,)).fetchone()
        return {"ok": True, "item": _public(row)}

    if path == "/api/schedules/vod" and method == "POST":
        playlist=_active_playlist(db,device)
        item_id=data.get("item_id")
        try:start=int(data.get("start"))
        except (TypeError,ValueError):raise ScheduleError(400,"Horário inválido.")
        current=int(time.time())
        if start<current+15 or start>current+366*86400:raise ScheduleError(400,"Escolha uma data futura em até 366 dias.")
        state=db.execute("SELECT generation FROM cat_state WHERE playlist=?",(playlist["id"],)).fetchone()
        item=db.execute("SELECT uid,name,kind FROM cat_item WHERE playlist=? AND generation=? AND uid=? ORDER BY pos LIMIT 1",(playlist["id"],state["generation"] if state else "",item_id)).fetchone()
        if not item or item["kind"] not in ("films","series"):raise ScheduleError(404,"Filme não encontrado.")
        ident=secrets.token_urlsafe(18)
        try:db.execute("INSERT INTO vod_reminders VALUES(?,?,?,?,?,?,'scheduled',?)",(ident,device["id"],playlist["id"],item["uid"],item["name"],start,current))
        except sqlite3.IntegrityError:return {"ok":True,"duplicate":True}
        return {"ok":True,"id":ident}

    if path == "/api/schedules/vod/due" and method == "GET":
        current=int(time.time())
        rows=db.execute("SELECT id,title,item_uid,starts_ts FROM vod_reminders WHERE device_id=? AND status='scheduled' AND starts_ts<=? AND starts_ts>? ORDER BY starts_ts LIMIT 20",(device["id"],current,current-300)).fetchall()
        if rows:db.executemany("UPDATE vod_reminders SET status='completed' WHERE id=?",((r["id"],) for r in rows))
        return {"items":[{"id":r["id"],"title":r["title"],"item_id":r["item_uid"],"start":r["starts_ts"]} for r in rows]}

    if path == "/api/schedules/cancel" and method == "POST":
        ident = data.get("id")
        if not isinstance(ident, str) or not ident or len(ident) > 100:
            raise ScheduleError(400, "Agendamento inválido.")
        row = db.execute("SELECT * FROM schedules WHERE id=? AND device_id=?", (ident, device["id"])).fetchone()
        if not row:
            vod = db.execute("SELECT * FROM vod_reminders WHERE id=? AND device_id=?", (ident, device["id"])).fetchone()
            if not vod:
                raise ScheduleError(404, "Agendamento não encontrado.")
            if vod["status"] != "scheduled":
                raise ScheduleError(409, "Este lembrete já foi concluído e não pode ser cancelado.")
            db.execute("UPDATE vod_reminders SET status='cancelled' WHERE id=?", (ident,))
            return {"ok": True}
        if row["status"] not in ("scheduled", "recording"):
            raise ScheduleError(409, "Este agendamento já foi concluído e não pode ser cancelado.")
        with _process_lock:
            process = _processes.pop(ident, None)
            if process and process.poll() is None:
                process.terminate()
        if row["recording_file"]:
            temp = _recordings_dir() / (row["recording_file"] + ".part")
            temp.unlink(missing_ok=True)
        db.execute("UPDATE schedules SET status='cancelled',updated_ts=? WHERE id=?", (int(time.time()), ident))
        return {"ok": True}

    if path == "/api/recordings/link" and method == "POST":
        ident = data.get("id")
        if not isinstance(ident, str) or not ident:
            raise ScheduleError(400, "Gravação inválida.")
        row = db.execute("SELECT * FROM schedules WHERE id=? AND device_id=?", (ident, device["id"])).fetchone()
        if not row or row["mode"] != "record" or row["status"] != "completed" or not row["recording_file"]:
            raise ScheduleError(404, "Gravação ainda não está disponível.")
        token = secrets.token_urlsafe(32)
        expiry = int(time.time()) + 600
        db.execute("DELETE FROM recording_tickets WHERE expires_ts<=?", (int(time.time()),))
        db.execute("INSERT INTO recording_tickets VALUES(?,?,?,?)",
                   (hashlib.sha256(token.encode()).hexdigest(), ident, device["id"], expiry))
        return {"url": "/recordings?ticket=" + token, "expires_in": 600}

    if path == "/api/recordings/delete" and method == "POST":
        ident = data.get("id")
        if not isinstance(ident, str) or not ident:
            raise ScheduleError(400, "Gravação inválida.")
        row = db.execute("SELECT * FROM schedules WHERE id=? AND device_id=?", (ident, device["id"])).fetchone()
        if not row or row["mode"] != "record" or row["status"] != "completed" or not row["recording_file"]:
            raise ScheduleError(404, "Gravação concluída não encontrada.")
        path = recording_path(row["recording_file"])
        if path:
            path.unlink(missing_ok=True)
        db.execute("DELETE FROM recording_tickets WHERE schedule_id=?", (ident,))
        db.execute("UPDATE schedules SET status='deleted',recording_file=NULL,updated_ts=? WHERE id=?",
                   (int(time.time()), ident))
        return {"ok": True}

    raise ScheduleError(404, "Recurso de programação não encontrado.")


def recording_path(filename: str | None) -> Path | None:
    if not filename or Path(filename).name != filename or not filename.endswith(".mp4"):
        return None
    return _recordings_dir() / filename


def stream_ticket(db: sqlite3.Connection, token: str):
    if not isinstance(token, str) or len(token) < 32 or len(token) > 128:
        return None
    hashed = hashlib.sha256(token.encode()).hexdigest()
    return db.execute(
        """SELECT s.* FROM recording_tickets t JOIN schedules s ON s.id=t.schedule_id
           WHERE t.token_hash=? AND t.device_id=s.device_id AND t.expires_ts>? AND s.status='completed'""",
        (hashed, int(time.time())),
    ).fetchone()


def _valid_until(value: str | None) -> bool:
    if not value:
        return True
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() > time.time()
    except ValueError:
        return False


def _fail(db: sqlite3.Connection, ident: str, message: str):
    db.execute("UPDATE schedules SET status='failed',error=?,updated_ts=? WHERE id=? AND status='scheduled'",
               (message[:300], int(time.time()), ident))


def _launch_recording(db: sqlite3.Connection, row: sqlite3.Row):
    enabled, reason, ffmpeg, hosts = _recording_config()
    if not enabled or not ffmpeg:
        _fail(db, row["id"], reason)
        return
    device = db.execute("SELECT * FROM devices WHERE id=?", (row["device_id"],)).fetchone()
    playlist = db.execute("SELECT * FROM playlists WHERE id=? AND device_id=?",
                          (row["playlist_id"], row["device_id"])).fetchone()
    if not device or not playlist or not _valid_until(device["expires"]) or not _valid_until(playlist["expires"]):
        _fail(db, row["id"], "Licença ou playlist expirou antes do início da gravação.")
        return
    state = db.execute("SELECT generation,status FROM cat_state WHERE playlist=?", (row["playlist_id"],)).fetchone()
    item = db.execute("SELECT * FROM cat_item WHERE playlist=? AND generation=? AND uid=? LIMIT 1",
                      (row["playlist_id"], state["generation"], row["item_uid"])).fetchone() if state and state["generation"] else None
    if not item or item["kind"] != "live":
        _fail(db, row["id"], "O canal não está mais disponível na playlist.")
        return
    host = (urlsplit(item["url"]).hostname or "").lower().rstrip(".")
    if host not in hosts:
        _fail(db, row["id"], "Domínio da origem não autorizado para gravação.")
        return
    try:
        catalog.safe_url(item["url"])
    except catalog.SourceError:
        _fail(db, row["id"], "A origem não passou na validação de endereço público.")
        return

    folder = _recordings_dir()
    try:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(folder, 0o700)
    except OSError:
        _fail(db, row["id"], "Não foi possível criar a pasta privada de gravações.")
        return
    max_gb = _env_int("HIPER_RECORDING_MAX_GB", 20, 1, 500)
    try:
        used = sum(p.stat().st_size for pattern in ("*.mp4", "*.part") for p in folder.glob(pattern) if p.is_file())
        free = shutil.disk_usage(folder).free
    except OSError:
        _fail(db, row["id"], "Não foi possível acessar a pasta de gravações.")
        return
    active_count = db.execute("SELECT COUNT(*) FROM schedules WHERE mode='record' AND status='recording'").fetchone()[0]
    max_concurrent = _env_int("HIPER_RECORDING_MAX_CONCURRENT", 1, 1, 4)
    if active_count >= max_concurrent:
        return
    if used >= max_gb * 1024**3 or free < 1024**3:
        _fail(db, row["id"], "Armazenamento insuficiente para iniciar a gravação.")
        return

    remaining = row["stop_ts"] - int(time.time())
    if remaining <= 15:
        _fail(db, row["id"], "O horário de gravação já passou.")
        return
    filename = uuid.uuid4().hex + ".mp4"
    final_path = folder / filename
    temp_path = folder / (filename + ".part")
    args = [
        ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-protocol_whitelist", "http,https,tcp,tls,crypto,data",
        "-rw_timeout", "15000000", "-i", item["url"],
        "-t", str(remaining), "-map", "0:v?", "-map", "0:a?",
        "-c", "copy", "-movflags", "+faststart", "-f", "mp4", str(temp_path),
    ]
    try:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, close_fds=True)
    except OSError:
        _fail(db, row["id"], "Não foi possível iniciar o gravador no servidor.")
        return
    with _process_lock:
        _processes[row["id"]] = process
    db.execute("UPDATE schedules SET status='recording',recording_file=?,updated_ts=?,error=NULL WHERE id=?",
               (filename, int(time.time()), row["id"]))


def _finish_recording(db: sqlite3.Connection, ident: str, process: subprocess.Popen):
    row = db.execute("SELECT recording_file FROM schedules WHERE id=?", (ident,)).fetchone()
    if not row or not row["recording_file"]:
        return
    folder = _recordings_dir()
    final_path = folder / row["recording_file"]
    temp_path = folder / (row["recording_file"] + ".part")
    try:
        ok = process.returncode == 0 and temp_path.is_file() and temp_path.stat().st_size > 1024
        if ok:
            os.replace(temp_path, final_path)
            db.execute("UPDATE schedules SET status='completed',updated_ts=?,error=NULL WHERE id=?",
                       (int(time.time()), ident))
        else:
            temp_path.unlink(missing_ok=True)
            db.execute("UPDATE schedules SET status='failed',updated_ts=?,error=? WHERE id=?",
                       (int(time.time()), "A origem encerrou ou não forneceu um arquivo MP4 válido.", ident))
    except OSError:
        db.execute("UPDATE schedules SET status='failed',updated_ts=?,error=? WHERE id=?",
                   (int(time.time()), "Falha ao finalizar o arquivo de gravação.", ident))
    finally:
        with _process_lock:
            _processes.pop(ident, None)


def _worker(db_path: str):
    while True:
        try:
            with closing(sqlite3.connect(db_path, timeout=20)) as db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA foreign_keys=ON")
                now_ts = int(time.time())
                db.execute("DELETE FROM recording_tickets WHERE expires_ts<=?", (now_ts,))
                active = db.execute("SELECT id FROM schedules WHERE mode='record' AND status='recording'").fetchall()
                for row in active:
                    with _process_lock:
                        process = _processes.get(row["id"])
                    if process is None:
                        interrupted = db.execute("SELECT recording_file FROM schedules WHERE id=?", (row["id"],)).fetchone()
                        if interrupted and interrupted["recording_file"]:
                            (_recordings_dir() / (interrupted["recording_file"] + ".part")).unlink(missing_ok=True)
                        db.execute("UPDATE schedules SET status='failed',error=?,updated_ts=? WHERE id=?",
                                   ("O serviço foi reiniciado durante a gravação.", now_ts, row["id"]))
                    elif process.poll() is not None:
                        _finish_recording(db, row["id"], process)
                due = db.execute(
                    "SELECT * FROM schedules WHERE mode='record' AND status='scheduled' AND start_ts<=? ORDER BY start_ts LIMIT 5",
                    (now_ts,),
                ).fetchall()
                for row in due:
                    if row["stop_ts"] <= now_ts:
                        _fail(db, row["id"], "O horário agendado passou enquanto o serviço estava indisponível.")
                    else:
                        _launch_recording(db, row)
                db.execute("UPDATE schedules SET status='completed',updated_ts=? WHERE mode='reminder' AND status='scheduled' AND stop_ts<=?",
                           (now_ts, now_ts))
                db.commit()
        except Exception:
            # The worker must never terminate the HTTP server if a recording fails.
            pass
        time.sleep(5)


def start_worker(db_path: str):
    global _worker_started
    configure(db_path)
    with _worker_lock:
        if _worker_started:
            return
        _worker_started = True
        thread = threading.Thread(target=_worker, args=(db_path,), name="hiperapps-programming", daemon=True)
        thread.start()
