"""Servidor de ativação e catálogo HiperApps. Python 3.10+."""
import argparse
import base64
import calendar
import hashlib
import hmac
import http.client
import json
import ipaddress
import os
import re
import secrets
import socket
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import catalog
import portal_sync
import programming
import native_api

ROOT = Path(__file__).resolve().parent
DB = os.getenv("HIPER_DB", str(ROOT / "data" / "hiperapps.sqlite"))
PUBLIC_URL = os.getenv("HIPER_PUBLIC_URL", "").rstrip("/")
ADMIN = os.getenv("HIPER_ADMIN_TOKEN", "")
MP_TOKEN = os.getenv("MP_ACCESS_TOKEN", "")
MP_SECRET = os.getenv("MP_WEBHOOK_SECRET", "")
UTC = timezone.utc
MEDIA_SECRET = secrets.token_bytes(32)
MEDIA_TTL = 300
_manifest_lock = threading.Lock()
_manifest_logo = ""
_manifest_refresh = 0.0


class Problem(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)



def _safe_media_url(url):
    """Accept only public HTTP(S) origins; media tickets are never an open proxy."""
    try:
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError
        port = parts.port or (443 if parts.scheme == "https" else 80)
        for info in socket.getaddrinfo(parts.hostname, port, type=socket.SOCK_STREAM):
            ip = ipaddress.ip_address(info[4][0])
            if not ip.is_global and os.getenv("HIPER_MEDIA_ALLOW_PRIVATE") != "1":
                raise Problem(403, "Origem de vídeo privada não permitida.")
        return url
    except Problem:
        raise
    except Exception:
        raise Problem(400, "Origem de vídeo inválida.")


def _media_ticket(url, expires=None, checked_origins=None):
    origin = urllib.parse.urlsplit(url).netloc
    if checked_origins is None or origin not in checked_origins:
        _safe_media_url(url)
        if checked_origins is not None:
            checked_origins.add(origin)
    exp = int(expires or (time.time() + MEDIA_TTL))
    payload = f"{exp}\n{url}".encode()
    sig = hmac.new(MEDIA_SECRET, payload, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(sig + payload).decode().rstrip("=")


def _media_from_ticket(ticket):
    try:
        raw = base64.urlsafe_b64decode(ticket + "=" * (-len(ticket) % 4))
        sig, payload = raw[:32], raw[32:]
        if not hmac.compare_digest(sig, hmac.new(MEDIA_SECRET, payload, hashlib.sha256).digest()):
            raise ValueError
        exp_text, url = payload.decode().split("\n", 1)
        if int(exp_text) < int(time.time()):
            raise Problem(410, "Link de vídeo expirado.")
        return url  # open_media validates and pins the destination on connection.
    except Problem:
        raise
    except Exception:
        raise Problem(403, "Link de vídeo inválido.")


def _proxied_media_url(url, checked_origins=None):
    if urllib.parse.urlsplit(url).scheme == "http":
        name = Path(urllib.parse.urlsplit(url).path).name or "stream"
        name = urllib.parse.quote(name, safe="._-")
        return "/media/" + name + "?ticket=" + urllib.parse.quote(_media_ticket(url,checked_origins=checked_origins), safe="")
    return url


def _rewrite_hls(text, base_url):
    out = []
    checked_origins = set()
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith("#"):
            absolute = urllib.parse.urljoin(base_url, stripped)
            line = _proxied_media_url(absolute,checked_origins) if absolute.startswith("http://") else absolute
        elif 'URI="' in line:
            def repl(match):
                absolute = urllib.parse.urljoin(base_url, match.group(1))
                value = _proxied_media_url(absolute,checked_origins) if absolute.startswith("http://") else absolute
                return 'URI="' + value + '"'
            line = re.sub(r'URI="([^"]+)"', repl, line)
        out.append(line)
    return "\n".join(out) + "\n"


def now():
    return datetime.now(UTC)


def stamp(date):
    return date.astimezone(UTC).isoformat(timespec="seconds") if date else None


def parse_date(value):
    if not value:
        return None
    try:
        date = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if len(str(value)) == 10:
            date = date.replace(hour=23, minute=59, second=59)
        return date.replace(tzinfo=UTC) if date.tzinfo is None else date.astimezone(UTC)
    except (ValueError, OverflowError):
        raise Problem(400, "Data inválida.")


def valid_until(value):
    return value is None or parse_date(value) > now()


def connect():
    db = sqlite3.connect(DB, timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def init():
    Path(DB).parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(connect()) as db, db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),trial_days INTEGER,annual INTEGER,lifetime INTEGER);
        INSERT OR IGNORE INTO settings VALUES(1,2,0,0);
        CREATE TABLE IF NOT EXISTS providers(code TEXT PRIMARY KEY,name TEXT,dns TEXT,expires TEXT,price INTEGER);
        CREATE TABLE IF NOT EXISTS devices(id INTEGER PRIMARY KEY,mac TEXT UNIQUE,key_hash TEXT,created TEXT,plan TEXT,expires TEXT,active_list INTEGER,provider_code TEXT REFERENCES providers(code));
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,device_id INTEGER REFERENCES devices(id),unlocked INTEGER);
        CREATE TABLE IF NOT EXISTS playlists(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id INTEGER REFERENCES devices(id),name TEXT,url TEXT,epg TEXT,expires TEXT,password_hash TEXT);
        CREATE INDEX IF NOT EXISTS lists_owner ON playlists(device_id);
        CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,device_id INTEGER REFERENCES devices(id),plan TEXT,cents INTEGER,payment_id TEXT UNIQUE,paid_at TEXT);
        CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY,n INTEGER,reset INTEGER);
        """)
        catalog.ensure_schema(db)
        portal_sync.ensure_schema(db)
        programming.ensure_schema(db)
        native_api.ensure_schema(db)


def required(data, name, label=None, limit=4096):
    value = data.get(name)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise Problem(400, f"Confira o campo {label or name}.")
    return value.strip()


def price(value):
    try:
        amount = Decimal(str(value))
        if amount.is_finite() and 0 <= amount <= 1000000 and amount == amount.quantize(Decimal(".01")):
            return int(amount * 100)
    except (ValueError, InvalidOperation):
        pass
    raise Problem(400, "Informe um valor em reais com até dois centavos decimais.")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(value, salt=None):
    salt = salt or secrets.token_hex(16)
    return salt + ":" + hashlib.pbkdf2_hmac("sha256", value.encode(), bytes.fromhex(salt), 180000).hex()


def matches_password(value, encoded):
    return bool(encoded and isinstance(value, str) and hmac.compare_digest(password_hash(value, encoded.split(":")[0]), encoded))


def rate(db, bucket, limit, window):
    seconds = int(time.time())
    db.execute("DELETE FROM attempts WHERE reset<=?", (seconds,))
    row = db.execute("""INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET n=n+1 RETURNING n""",
                     (bucket, seconds + window)).fetchone()
    db.commit()
    if row[0] > limit:
        raise Problem(429, "Muitas tentativas. Tente novamente mais tarde.")


def settings(db):
    row = db.execute("SELECT * FROM settings").fetchone()
    return {"trial_days": row["trial_days"], "prices": {p: row[p] / 100 for p in ("annual", "lifetime")}}


def public_device(db, device, unlocked):
    linked = portal_sync.is_linked(db, device["id"])
    lists = []
    for row in db.execute("SELECT * FROM playlists WHERE device_id=? ORDER BY id", (device["id"],)):
        info = {k: row[k] for k in ("id", "name", "expires")}
        locked = bool(row["password_hash"])
        visible = (not locked or unlocked == row["id"]) and valid_until(row["expires"]) and (not linked or valid_until(device["expires"]))
        info.update(locked=locked, unlocked=visible, url=row["url"] if visible else "", epg=row["epg"] if visible else "")
        lists.append(info)
    return {**{k: device[k] for k in ("mac", "plan", "expires", "active_list")},
            "active": valid_until(device["expires"]), "lists": lists, **settings(db),
            "portal_linked": linked,
            "portal_url": portal_sync.PUBLIC if linked else ""}


def issue(db, device):
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO sessions(token,device_id) VALUES(?,?)", (digest(token), device["id"]))
    return {"token": token, "device": public_device(db, device, None)}


def credentials(db, path, data, ip):
    if path == "/api/device":
        rate(db, "create:" + ip, 40, 3600)
        if portal_sync.enabled():
            registered = portal_sync.register(db, password_hash, stamp, now, ip)
            d = db.execute("SELECT * FROM devices WHERE id=?", (registered["device_id"],)).fetchone()
            return {"mac": registered["mac"], "key": registered["key"], **issue(db, d)}
        key = secrets.token_hex(8).upper()
        while True:
            raw = bytearray(secrets.token_bytes(6))
            raw[0] = raw[0] & 252 | 2
            mac = raw.hex(":").upper()
            result = db.execute("INSERT OR IGNORE INTO devices(mac,key_hash,created,plan,expires) VALUES(?,?,?,'trial',?)",
                                (mac, password_hash(key), stamp(now()), stamp(now() + timedelta(days=settings(db)["trial_days"]))))
            if result.rowcount:
                break
        d = db.execute("SELECT * FROM devices WHERE mac=?", (mac,)).fetchone()
        return {"mac": mac, "key": key, **issue(db, d)}
    if portal_sync.enabled():
        raise Problem(403, "A identidade deste aplicativo é fixa. Solicite uma transferência ao administrador.")
    rate(db, "auth:" + ip, 80, 900)
    mac = required(data,"mac").upper().replace("-",":")
    d = db.execute("SELECT * FROM devices WHERE mac=?", (mac,)).fetchone()
    if not d or not matches_password(required(data,"key").upper(), d["key_hash"]):
        raise Problem(401, "MAC ou chave do dispositivo incorreta.")
    return issue(db, d)


def sports_feed(day):
    # Only a local root-managed, licensed normalized feed. No arbitrary network URL or scraping.
    if day not in ("today","live","tomorrow","standings"):raise Problem(400,"Filtro inválido.")
    path=Path("/opt/hiperapps-app-integrado-homolog/.sports-feed.json")
    try:
        with path.open("rb") as f:raw=f.read(2_000_001)
        if len(raw)>2_000_000:raise ValueError("size")
        data=json.loads(raw)
        stamp=int(data["updated_at"]);age=int(time.time())-stamp
        if age < -60 or age>86400:raise ValueError("date")
        source=data.get("attribution","")
        if not isinstance(source,str) or not source.strip():raise ValueError("source")
        rows=data[day]
        if not isinstance(rows,list):raise ValueError("rows")
        items=[]
        for row in rows[:250]:
            if not isinstance(row,dict) or not isinstance(row.get("title"),str):continue
            items.append({k:str(row.get(k,""))[:limit] for k,limit in (("title",240),("meta",500),("details",6000))})
        return {"available":True,"stale":age>300,"attribution":source[:200],"items":items}
    except (OSError,ValueError,TypeError,KeyError):return {"available":False,"items":[]}


def public_url(value):
    catalog.safe_url(value)
    return value


def manage_list(db, d, session, path, data, ip):
    row = None
    if data.get("id") is not None:
        row = db.execute("SELECT * FROM playlists WHERE id=? AND device_id=?", (data["id"], d["id"])).fetchone()
        if not row:
            raise Problem(404, "Lista não encontrada.")
    elif path != "/api/list":
        raise Problem(400, "Escolha uma lista.")
    if row and row["password_hash"] and session["unlocked"] != row["id"]:
        rate(db, "list:" + ip + ":" + str(row["id"]), 20, 300)
        if not matches_password(data.get("password" if path.endswith("/select") else "current_password"),row["password_hash"]):
            raise Problem(403, "Informe a senha da lista.")
    if path.endswith("/delete"):
        db.execute("DELETE FROM playlists WHERE id=?", (row["id"],))
        db.execute("UPDATE devices SET active_list=NULL WHERE id=? AND active_list=?", (d["id"],row["id"]))
    elif path.endswith("/select"):
        if not valid_until(row["expires"]):
            raise Problem(403, "Lista expirada.")
        db.execute("UPDATE devices SET active_list=? WHERE id=?", (row["id"],d["id"]))
        db.execute("UPDATE sessions SET unlocked=? WHERE token=?", (row["id"],session["token"]))
        chosen = db.execute("SELECT * FROM devices WHERE id=?", (d["id"],)).fetchone()
        return {"ok":True,"device":public_device(db,chosen,row["id"])}
    else:
        name = required(data,"name","Nome da lista",200)
        url = public_url(required(data,"url")) if "url" in data or not row else row["url"]
        epg = data.get("epg", row["epg"] if row else "") or ""
        if epg:
            public_url(epg)
        expiry = stamp(parse_date(data["expires"])) if "expires" in data else row["expires"] if row else None
        pwd = row["password_hash"] if row else ""
        if "password" in data:
            pwd = password_hash(data["password"]) if data["password"] else ""
        if row:
            db.execute("UPDATE playlists SET name=?,url=?,epg=?,expires=?,password_hash=? WHERE id=?", (name,url,epg,expiry,pwd,row["id"]))
            if pwd != row["password_hash"]:
                db.execute("UPDATE sessions SET unlocked=NULL WHERE device_id=? AND unlocked=?", (d["id"],row["id"]))
        else:
            ident = db.execute("INSERT INTO playlists(device_id,name,url,epg,expires,password_hash) VALUES(?,?,?,?,?,?)",
                               (d["id"],name,url,epg,expiry,pwd)).lastrowid
            if not d["active_list"] and not pwd:
                db.execute("UPDATE devices SET active_list=? WHERE id=?", (ident,d["id"]))
            return {"ok":True,"id":ident}
    return {"ok":True}


def linked_provider_activate(db, device, data, ip):
    rate(db, "provider:" + ip, 40, 900)
    code = required(data, "code", "Código do provedor", 64)
    key = required(data, "device_key", "Chave do dispositivo", 6)
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,64}", code) or not re.fullmatch(r"[0-9]{6}", key):
        raise Problem(400, "Confira o código do provedor e a chave do dispositivo.")
    credentials = {}
    for field in ("username","password"):
        value = data.get(field)
        if not isinstance(value, str) or not value or len(value) > 180:
            raise Problem(400, "Informe o usuário e a senha do provedor.")
        credentials[field] = value
    query = urllib.parse.urlencode(credentials)
    def verify(base):
        playlist = base + "/get.php?" + query + "&type=m3u_plus&output=m3u8"
        if len(playlist) > 2048:
            raise Problem(400, "O endereço da playlist excede o limite do portal.")
        try:
            with catalog.open_public(base + "/player_api.php?" + query, timeout=12, allow_redirects=False) as source:
                raw = source.read(262145)
            if len(raw) > 262144:
                raise ValueError()
            account = json.loads(raw)["user_info"]
            if str(account.get("auth")) != "1" or str(account.get("status","")).lower() != "active":
                raise ValueError()
            expiry = account.get("exp_date")
            if expiry not in (None, "", 0, "0") and int(expiry) <= time.time():
                raise Problem(403, "Lista expirada.")
        except Problem:
            raise
        except (ValueError, KeyError, TypeError, AttributeError, OSError, http.client.HTTPException):
            raise Problem(403, "O provedor não confirmou as credenciais desta conta.") from None
        return playlist
    return portal_sync.activate_tv_provider(db, device, key, code, ip, verify)


def provider_activate(db, d, data, ip):
    rate(db, "provider:" + ip, 40, 900)
    p = db.execute("SELECT * FROM providers WHERE code=?", (required(data,"code"),)).fetchone()
    if not p or not valid_until(p["expires"]):
        raise Problem(403, "Código do provedor inválido ou expirado.")
    base = p["dns"].rstrip("/")
    expires = None
    if data.get("url"):
        url = public_url(required(data,"url"))
        source, origin = urllib.parse.urlsplit(url), urllib.parse.urlsplit(base)
        if (source.scheme, source.hostname, source.port) != (origin.scheme, origin.hostname, origin.port):
            raise Problem(400, "A lista deve pertencer ao DNS cadastrado pelo provedor.")
    else:
        query = urllib.parse.urlencode({k: required(data,k) for k in ("username","password")})
        try:
            with catalog.open_public(base + "/player_api.php?" + query) as stream:
                account = json.loads(stream.read(262145))["user_info"]
            if str(account.get("auth")) != "1" or str(account.get("status","")).lower() != "active":
                raise ValueError()
            if str(account.get("exp_date") or "0") != "0":
                expires = stamp(datetime.fromtimestamp(int(account["exp_date"]), UTC))
                if not valid_until(expires):
                    raise Problem(403, "Lista expirada.")
        except Problem:
            raise
        except Exception:
            raise Problem(403, "O provedor não confirmou as credenciais desta conta.")
        url = base + "/get.php?" + query + "&type=m3u_plus&output=m3u8"
    epg = base + "/xmltv.php?" + query if not data.get("url") else ""
    existing = db.execute("SELECT id,password_hash FROM playlists WHERE device_id=? AND url=?",(d["id"],url)).fetchone()
    ident = existing["id"] if existing else db.execute("INSERT INTO playlists(device_id,name,url,epg,expires,password_hash) VALUES(?,?,?,?,?,'')",
                                                       (d["id"],str(data.get("name") or p["name"])[:200],url,epg,expires)).lastrowid
    db.execute("""UPDATE devices SET plan='partner',expires=?,provider_code=?
                  WHERE id=? AND plan!='lifetime' AND (plan!='annual' OR expires<=?)""",
               (p["expires"],p["code"],d["id"],stamp(now())))
    db.execute("UPDATE devices SET active_list=? WHERE id=?", (ident,d["id"]))
    return {"ok":True,"id":ident}


def payment_api(path, data=None, idem=None):
    headers = {"Authorization": "Bearer " + MP_TOKEN, "Content-Type":"application/json"}
    if idem:
        headers["X-Idempotency-Key"] = idem
    req = urllib.request.Request("https://api.mercadopago.com" + path, headers=headers,
                                 data=json.dumps(data).encode() if data is not None else None)
    try:
        with urllib.request.urlopen(req,timeout=15) as res:
            return json.load(res)
    except (OSError,ValueError):
        raise Problem(502,"O Mercado Pago não respondeu. Tente novamente.")


def checkout(db, d, data):
    if not MP_TOKEN or not MP_SECRET or not PUBLIC_URL.startswith("https://"):
        raise Problem(503,"O estabelecimento ainda precisa configurar o Mercado Pago.")
    plan = data.get("plan")
    if plan not in ("annual","lifetime"):
        raise Problem(400,"Plano inválido.")
    cents = db.execute("SELECT annual,lifetime FROM settings").fetchone()[plan]
    if not cents:
        raise Problem(503,"O preço deste plano ainda não foi configurado.")
    ref = secrets.token_hex(20)
    db.execute("INSERT INTO orders(id,device_id,plan,cents) VALUES(?,?,?,?)",(ref,d["id"],plan,cents))
    db.commit()
    response = payment_api("/checkout/preferences", {
        "items":[{"id":plan,"title":"HiperApps " + ("Anual" if plan=="annual" else "Vitalício"),
                  "quantity":1,"currency_id":"BRL","unit_price":cents/100}],
        "external_reference":ref,"notification_url":PUBLIC_URL+"/api/payment/webhook?source_news=webhooks",
        "back_urls":{k:PUBLIC_URL+"/cliente" for k in ("success","pending","failure")},"auto_return":"approved"
    },ref)
    return {"url":response["init_point"]}


def webhook(db, handler, query):
    if not MP_SECRET or not MP_TOKEN:
        raise Problem(503,"Pagamento indisponível.")
    payid = query.get("data.id",[""])[0]
    request_id = handler.headers.get("X-Request-Id","")
    sig = dict(part.strip().split("=",1) for part in handler.headers.get("X-Signature","").split(",") if "=" in part)
    ts = sig.get("ts","")
    signed = f"id:{payid};request-id:{request_id};ts:{ts};"
    if not payid.isascii() or not payid.isdigit() or not request_id or not ts.isdigit() or not hmac.compare_digest(
            sig.get("v1",""),hmac.new(MP_SECRET.encode(), signed.encode(), hashlib.sha256).hexdigest()):
        raise Problem(403,"Assinatura inválida.")
    payment = payment_api("/v1/payments/" + payid)
    if payment.get("status") != "approved":
        return {"ok":True}
    db.execute("BEGIN IMMEDIATE")
    order = db.execute("SELECT * FROM orders WHERE id=?",(payment.get("external_reference"),)).fetchone()
    if not order or order["paid_at"]:
        return {"ok":True}
    if str(payment.get("id")) != payid or payment.get("currency_id") != "BRL" or price(payment.get("transaction_amount")) != order["cents"]:
        raise Problem(409,"Pagamento divergente.")
    d = db.execute("SELECT * FROM devices WHERE id=?",(order["device_id"],)).fetchone()
    if d["plan"] != "lifetime":
        expires = None
        if order["plan"] == "annual":
            start = max(now(),parse_date(d["expires"]) or now()) if d["plan"]=="annual" else now()
            expires = stamp(start.replace(year=start.year+1,day=min(start.day,calendar.monthrange(start.year+1,start.month)[1])))
        db.execute("UPDATE devices SET plan=?,expires=?,provider_code=NULL WHERE id=?", (order["plan"],expires,d["id"]))
    db.execute("UPDATE orders SET payment_id=?,paid_at=? WHERE id=?",(payid,stamp(now()),order["id"]))
    return {"ok":True}


def admin_action(db, method, path, data):
    if method == "GET" and path == "/api/admin":
        devices = [{**dict(r),"active":valid_until(r["expires"])} for r in db.execute("SELECT mac,plan,created,expires,provider_code FROM devices ORDER BY id DESC")]
        providers = [{**dict(r),"price":r["price"]/100} for r in db.execute("SELECT * FROM providers ORDER BY rowid DESC")]
        payments = [dict(r) for r in db.execute("SELECT devices.mac,orders.plan,orders.cents/100.0 AS amount,paid_at FROM orders JOIN devices ON device_id=devices.id WHERE paid_at IS NOT NULL ORDER BY paid_at DESC")]
        return {**settings(db),"devices":devices,"providers":providers,"payments":payments}
    if method == "POST" and path == "/api/admin/settings":
        days = int(data["trial_days"])
        if not 0 <= days <= 3650:
            raise Problem(400,"Informe um período de teste entre 0 e 3650 dias.")
        db.execute("UPDATE settings SET trial_days=?,annual=?,lifetime=?", (days,price(data["annual"]),price(data["lifetime"])))
        return {"ok":True}
    if method == "POST" and path == "/api/admin/provider":
        name = required(data,"name","Nome",200)
        dns = required(data,"dns","DNS").rstrip("/")
        if "://" not in dns:
            dns = "https://" + dns
        public_url(dns)
        parts = urllib.parse.urlsplit(dns)
        if parts.query or parts.fragment or parts.username or parts.password:
            raise Problem(400,"Informe a URL base do provedor.")
        expires = stamp(parse_date(required(data,"expires","Validade")))
        if not valid_until(expires):
            raise Problem(400,"Informe uma validade futura.")
        cents = price(data["price"])
        for attempt in range(100):
            code = str(100000 + secrets.randbelow(900000))
            inserted = db.execute("INSERT OR IGNORE INTO providers VALUES(?,?,?,?,?)",(code,name,dns,expires,cents))
            if inserted.rowcount:
                return {"ok":True,"code":code}
        raise Problem(503,"Não foi possível gerar o código.")
    raise Problem(404,"Recurso não encontrado.")


def installation_manifest():
    """Use only public metadata from the configured portal. Never fetch a logo URL."""
    global _manifest_logo, _manifest_refresh
    manifest = json.loads((ROOT / "public/app.webmanifest").read_text(encoding="utf-8"))
    if not portal_sync.enabled():
        return manifest
    with _manifest_lock:
        if time.monotonic() >= _manifest_refresh:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), portal_sync._NoRedirect())
            try:
                with opener.open(portal_sync.API + "/api/branding",timeout=1.5) as response:
                    raw = response.read(16385)
                if len(raw)>16384:
                    raise ValueError("Metadados da marca muito grandes")
                config = json.loads(raw)
                logo = config["logo_url"]
                if not isinstance(logo,str):
                    raise ValueError("Campo de marca inválido")
                u = urllib.parse.urlsplit(logo)
                _manifest_logo = logo if (len(logo)<=1200 and u.scheme=="https" and u.hostname and
                    u.username is None and u.password is None and not re.search(r"[\x00-\x20\\]",logo)) else ""
            except (OSError, ValueError, TypeError, KeyError):
                # A temporary portal outage retains the most recent valid install identity.
                pass
            _manifest_refresh = time.monotonic()+3
        logo = _manifest_logo
    if logo:
        uploaded = re.fullmatch(r"https://ativar\.hiperapps\.online/api/branding/image/logo\?v=([0-9a-f]{20})",logo)
        if uploaded:
            for size in (192,512):
                manifest["icons"].append({"src": "https://ativar.hiperapps.online/api/branding/pwa-icon/"
                    + str(size) + ".svg?v=" + uploaded.group(1),
                    "sizes":f"{size}x{size}","type":"image/svg+xml","purpose":"any"})
        else:
            manifest["icons"].append({"src":logo,"sizes":"any","purpose":"any"})
    return manifest


class Handler(SimpleHTTPRequestHandler):
    server_version = "HiperApps"
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(ROOT / "public"),**kwargs)

    def log_request(self,code="-",size="-"):
        # Prevent credentials or player URLs in request queries from entering logs.
        self.log_message("%s %s %s",self.command,urllib.parse.urlsplit(self.path).path,code)

    def send_json(self,status,obj,launcher=False):
        body = json.dumps(obj,ensure_ascii=False,allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(body)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        if launcher:
            self.send_header("Access-Control-Allow-Origin","*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/app.webmanifest":
            self.send_manifest()
            return
        if path == "/recordings":
            self.recording_file()
            return
        if path == "/media" or path.startswith("/media/"):
            self.media_proxy()
            return
        if portal_sync.enabled() and path in ("/admin", "/cliente", "/site"):
            if portal_sync.PUBLIC:
                target = {"/admin": "/admin", "/cliente": "/login", "/site": "/vendas"}[path]
                self.send_response(302)
                self.send_header("Location", portal_sync.PUBLIC + target)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
            else:
                self.send_error(404, "Use o portal de ativação oficial.")
        elif path.startswith("/api/"):
            self.api("GET")
        elif path in ("/msx/start.json","/msx/launcher.json","/start.json"):
            if PUBLIC_URL:
                origin = PUBLIC_URL
            else:
                from ipaddress import ip_address
                host = self.headers.get("Host","localhost").split(":")[0]
                if host not in ("localhost","127.0.0.1"):
                    try:
                        ip_address(host)
                    except ValueError:
                        self.send_json(503,{"error":"Configure HIPER_PUBLIC_URL."})
                        return
                origin = "http://" + self.headers.get("Host","localhost")
            if path.endswith("start.json"):
                payload = {"name":"HiperApps","version":"1.0.0","parameter":"content:" + origin + "/msx/launcher.json"}
            else:
                payload = {"type":"pages","headline":"HiperApps","pages":[{"items":[{"type":"button","layout":"0,0,12,6","icon":"play-arrow","label":"Abrir HiperApps","action":"link:"+origin+"/tv"}]}]}
            self.send_json(200,payload,True)
        else:
            if path.rstrip("/") in ("","/tv","/admin","/site","/cliente"):
                self.path = "/index.html"
            super().do_GET()

    def do_HEAD(self):
        if urllib.parse.urlsplit(self.path).path == "/app.webmanifest":
            self.send_manifest()
        else:
            super().do_HEAD()

    def send_manifest(self):
        body = json.dumps(installation_manifest(), ensure_ascii=False).encode("utf-8")
        tag = '"' + hashlib.sha256(body).hexdigest() + '"'
        candidates = [v.strip().removeprefix("W/") for v in self.headers.get("If-None-Match","").split(",")]
        fresh = tag in candidates or "*" in candidates
        self.send_response(304 if fresh else 200)
        self.send_header("ETag",tag)
        self.send_header("Cache-Control","public, no-cache")
        if not fresh:
            self.send_header("Content-Type","application/manifest+json; charset=utf-8")
            self.send_header("Content-Length",str(len(body)))
            self.send_header("X-Content-Type-Options","nosniff")
        self.end_headers()
        if not fresh and self.command!="HEAD":
            self.wfile.write(body)

    def end_headers(self):
        try:
            path = urllib.parse.urlsplit(self.path).path
        except Exception:
            path = ""
        if path == "/media" or path.startswith("/media/"):
            self.send_header("Content-Security-Policy", "sandbox; default-src 'none'")
            self.send_header("Referrer-Policy","no-referrer")
        if path == "/tv" or path == "/index.html" or path.endswith(".js") or path.endswith(".css"):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
        super().end_headers()

    def list_directory(self,path):
        self.send_error(404)
        return None

    def media_proxy(self):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        try:
            target = _media_from_ticket(query.get("ticket", [""])[0])
            headers = {
                "User-Agent": self.headers.get("User-Agent", "HiperApps/1.0"),
                "Accept": self.headers.get("Accept", "*/*"),
            }
            if self.headers.get("Range"):
                headers["Range"] = self.headers["Range"]
            with closing(catalog.open_media(target,headers,os.getenv("HIPER_MEDIA_ALLOW_PRIVATE")=="1")) as media:
                upstream = media.response
                if upstream.status not in (200,206):
                    raise Problem(upstream.status if 400 <= upstream.status < 600 else 502,
                                  "Origem de vídeo recusou a reprodução.")
                final_url = media.url
                ctype = upstream.headers.get_content_type()
                is_hls = ctype in ("application/vnd.apple.mpegurl", "application/x-mpegurl") or urllib.parse.urlsplit(final_url).path.lower().endswith(".m3u8")
                if is_hls:
                    raw = upstream.read(8 * 1024 * 1024 + 1)
                    if len(raw) > 8 * 1024 * 1024:
                        raise Problem(502, "Manifesto HLS muito grande.")
                    body = _rewrite_hls(raw.decode("utf-8", "replace"), final_url).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "private, no-store")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                status = getattr(upstream, "status", 200)
                self.send_response(status)
                self.send_header("X-Accel-Buffering","no")
                for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                    value = upstream.headers.get(name)
                    if value:
                        self.send_header(name, value)
                self.send_header("Cache-Control", "private, no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                while True:
                    chunk = upstream.read1(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except Problem as exc:
            self.send_error(exc.status, str(exc))
        except urllib.error.HTTPError as exc:
            self.send_error(exc.code if 400 <= exc.code < 600 else 502, "Origem de vídeo recusou a reprodução.")
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            self.send_error(502, "Não foi possível acessar a origem do vídeo.")

    def recording_file(self):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        ticket = query.get("ticket", [""])[0]
        try:
            with closing(connect()) as db:
                row = programming.stream_ticket(db, ticket)
                if not row:
                    self.send_error(404, "Gravação não encontrada ou link expirado.")
                    return
                path = programming.recording_path(row["recording_file"])
                if not path or not path.is_file():
                    self.send_error(404, "Arquivo de gravação indisponível.")
                    return
                size = path.stat().st_size
                start, end, status = 0, size - 1, 200
                requested = self.headers.get("Range", "")
                if requested:
                    match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested.strip())
                    if not match or (not match.group(1) and not match.group(2)):
                        self.send_response(416)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.end_headers()
                        return
                    if match.group(1):
                        start = int(match.group(1))
                        end = int(match.group(2)) if match.group(2) else size - 1
                    else:
                        suffix = int(match.group(2))
                        start = max(0, size - suffix)
                    if start >= size or end < start:
                        self.send_response(416)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.end_headers()
                        return
                    end = min(end, size - 1)
                    status = 206
                length = end - start + 1
                self.send_response(status)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(length))
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Cache-Control", "private, no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Disposition", 'inline; filename="hiperapps-gravacao.mp4"')
                if status == 206:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.end_headers()
                with path.open("rb") as stream:
                    stream.seek(start)
                    remaining = length
                    while remaining:
                        chunk = stream.read(min(1024 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_POST(self):
        self.api("POST")

    def api(self,method):
        try:
            url = urllib.parse.urlsplit(self.path)
            path = url.path
            data = {}
            if method=="POST":
                size = int(self.headers.get("Content-Length","0"))
                if not 0 <= size <= 65536:
                    raise Problem(413,"Requisição muito grande.")
                data = json.loads(self.rfile.read(size) or b"{}")
                if not isinstance(data,dict):
                    raise Problem(400,"JSON inválido.")
            token = self.headers.get("Authorization","")
            token = token[7:] if token.startswith("Bearer ") else ""
            with closing(connect()) as db, db:
                ip = self.client_address[0]
                if os.getenv("HIPER_LOCAL_PROXY")=="1" and ipaddress.ip_address(ip).is_loopback:
                    forwarded=self.headers.get("X-Real-IP")
                    if forwarded:
                        ip=str(ipaddress.ip_address(forwarded))
                if path.startswith("/api/roku/"):
                    result = native_api.route(globals(), db, method, path, data, ip)
                elif path=="/api/config" and method=="GET":
                    result = settings(db)
                elif path in ("/api/device","/api/login") and method=="POST":
                    result = credentials(db,path,data,ip)
                elif path.startswith("/api/admin"):
                    if portal_sync.enabled():
                        raise Problem(404, "Administração disponível no portal de ativação.")
                    if not ADMIN:
                        raise Problem(503,"Configure o acesso administrativo no servidor.")
                    if not hmac.compare_digest(token.encode(),ADMIN.encode()):
                        rate(db,"admin:"+ip,15,300)
                        raise Problem(401,"Acesso administrativo inválido.")
                    result = admin_action(db,method,path,data)
                elif path=="/api/payment/webhook" and method=="POST":
                    if portal_sync.enabled():
                        raise Problem(404,"Pagamentos são administrados pelo portal.")
                    result = webhook(db,self,urllib.parse.parse_qs(url.query))
                else:
                    s = db.execute("SELECT * FROM sessions WHERE token=?",(digest(token),)).fetchone()
                    if not s or not native_api.valid_session(db,s["token"]):
                        raise Problem(401,"Entre com a MAC e a chave do dispositivo.")
                    d = db.execute("SELECT * FROM devices WHERE id=?",(s["device_id"],)).fetchone()
                    linked = portal_sync.is_linked(db,d["id"])
                    if portal_sync.enabled() and not linked:
                        raise Problem(403, "Dispositivo não vinculado ao portal.")
                    if linked and path != "/api/logout":
                        d = portal_sync.sync(db,d)
                    if linked and path in ("/api/list", "/api/list/delete", "/api/checkout"):
                        raise Problem(409, "Nesta instalação, gerencie listas, provedores e pagamentos pelo portal do cliente.")
                    if path=="/api/me" and method=="GET":
                        result = public_device(db,d,s["unlocked"])
                    elif path=="/api/logout" and method=="POST":
                        db.execute("DELETE FROM sessions WHERE token=?", (s["token"],))
                        result = {"ok":True}
                    elif path in ("/api/list","/api/list/delete","/api/list/select") and method=="POST":
                        if linked and path=="/api/list/select":
                            if not valid_until(d["expires"]):raise Problem(403,"Licença do aplicativo expirada.")
                            if not db.execute("SELECT 1 FROM portal_playlist_links WHERE device_id=? AND local_id=?",(d["id"],data.get("id"))).fetchone():raise Problem(404,"Playlist não encontrada.")
                        result = manage_list(db,d,s,path,data,ip)
                    elif path=="/api/sports" and method=="GET":
                        if not valid_until(d["expires"]):raise Problem(403,"Licença do aplicativo expirada.")
                        result=sports_feed(urllib.parse.parse_qs(url.query).get("day",["today"])[0])
                    elif path=="/api/provider" and method=="POST":
                        result = linked_provider_activate(db,d,data,ip) if linked else provider_activate(db,d,data,ip)
                    elif path=="/api/checkout" and method=="POST":
                        result = checkout(db,d,data)
                    elif path.startswith("/api/schedules") or path.startswith("/api/recordings/"):
                        if not valid_until(d["expires"]):
                            raise Problem(403,"Licença do aplicativo expirada.")
                        if path in ("/api/schedules", "/api/schedules/vod") and method=="POST":
                            locked=db.execute("SELECT id FROM playlists WHERE id=? AND device_id=? AND COALESCE(password_hash,'')<>''",(d["active_list"],d["id"])).fetchone()
                            if locked and locked["id"]!=s["unlocked"]:
                                raise Problem(403,"Desbloqueie a playlist em Playlist.")
                        result = programming.route(db,d,method,path,data)
                    elif path.startswith("/api/catalog/"):
                        if not valid_until(d["expires"]):
                            raise Problem(403,"Licença do aplicativo expirada.")
                        row = db.execute("SELECT * FROM playlists WHERE id=? AND device_id=?",(d["active_list"],d["id"])).fetchone()
                        if not row:
                            raise Problem(409,"Adicione e selecione uma playlist para abrir o catálogo.")
                        requested = urllib.parse.parse_qs(url.query).get("playlist")
                        if requested is not None and requested != [str(row["id"])]:
                            raise Problem(409,"A playlist em uso mudou. Abra novamente a lista desejada.")
                        if row["password_hash"] and s["unlocked"] != row["id"]:
                            raise Problem(403,"Desbloqueie a playlist em Playlist.")
                        if not valid_until(row["expires"]):
                            raise Problem(403,"Lista expirada.")
                        if path == "/api/catalog/metadata" and method == "GET":
                            q=urllib.parse.parse_qs(url.query)
                            uid=(q.get("id") or [""])[0]
                            try: pos=int((q.get("pos") or ["0"])[0])
                            except ValueError: pos=0
                            state=db.execute("SELECT COALESCE(generation,pending) AS generation FROM cat_state WHERE playlist=?",(row["id"],)).fetchone()
                            item=db.execute("SELECT name,kind,synopsis FROM cat_item WHERE playlist=? AND generation=? AND pos=? AND uid=?",(row["id"],state["generation"] if state else "",pos,uid)).fetchone()
                            if not item or item["kind"] not in ("films","series"): raise Problem(404,"Título não encontrado.")
                            title=item["name"]
                            m=re.search(r"(?:\(|\[|\b)((?:19|20)\d{2})(?:\)|\]|\b)",title)
                            year=int(m.group(1)) if m else None
                            result={"synopsis":item["synopsis"] or "","source":"provider" if item["synopsis"] else ""}
                            if not result["synopsis"]:
                                meta=portal_sync.movie_metadata(db,d,title,year,item["kind"])
                                if meta.get("found") and meta.get("overview"):
                                    result={"synopsis":meta["overview"],"source":"tmdb","tmdb_id":meta.get("tmdb_id")}
                        else:
                            result = catalog.route(self,db,d,method,path,data,playlist=row)
                        if path == "/api/catalog/play" and isinstance(result, dict) and str(result.get("url", "")).startswith("http://"):
                            result = dict(result)
                            result["source_url"] = result["url"]
                            result["url"] = _proxied_media_url(result["url"])
                        if result is None:
                            raise Problem(404,"Recurso não encontrado.")
                    else:
                        raise Problem(404,"Recurso não encontrado.")
            self.send_json(200,result)
        except Problem as e:
            self.send_json(e.status,{"error":str(e)})
        except programming.ScheduleError as e:
            self.send_json(e.status,{"error":str(e)})
        except portal_sync.PortalError as e:
            self.send_json(e.status,{"error":str(e)})
        except catalog.SourceError as e:
            self.send_json(400,{"error":str(e)})
        except (ValueError,KeyError,TypeError,UnicodeError):
            self.send_json(400,{"error":"Confira os dados informados."})
        except (BrokenPipeError, ConnectionResetError):
            return
        except sqlite3.OperationalError:
            self.send_json(503,{"error":"Banco de dados indisponível. Tente novamente."})
        except Exception:
            self.send_json(500,{"error":"Não foi possível concluir a operação."})


def prepare_desktop():
    global ADMIN, DB
    folder = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "HiperApps"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    DB = os.getenv("HIPER_DB", str(folder / "hiperapps.sqlite"))
    if not ADMIN:
        path = folder / "admin-token.txt"
        if not path.exists():
            # Publish a fully written token atomically, also on simultaneous launches.
            tmp = folder / (".token-" + secrets.token_hex(12))
            try:
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w", encoding="ascii") as f:
                    f.write(secrets.token_urlsafe(32))
                try:
                    os.link(tmp, path)
                except FileExistsError:
                    pass
            finally:
                tmp.unlink(missing_ok=True)
        ADMIN = path.read_text(encoding="ascii").strip()
        if not ADMIN:
            raise SystemExit("A credencial administrativa salva está vazia.")
        print("A chave do painel administrativo está em", path, flush=True)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description="Servidor HiperApps")
    parser.add_argument("--host", default=os.getenv("HIPER_HOST","127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT","8080")))
    parser.add_argument("--desktop", action="store_true", help="Guardar dados no perfil do usuário e abrir a TV")
    args = parser.parse_args()
    if args.desktop:
        prepare_desktop()
    if portal_sync.enabled():
        os.umask(0o077)
    programming.configure(DB)
    init()
    programming.start_worker(DB)
    with ThreadingHTTPServer((args.host,args.port),Handler) as http:
        if args.desktop:
            import webbrowser
            origin = f"http://127.0.0.1:{http.server_port}"
            print("TV:", origin + "/tv", "\nPainel do cliente:", origin + "/cliente",
                  "\nAdministração:", origin + "/admin", flush=True)
            webbrowser.open(origin + "/tv")
        http.serve_forever()
