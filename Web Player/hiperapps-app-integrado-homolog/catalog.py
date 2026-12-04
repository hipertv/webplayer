"""Incremental M3U and XMLTV import, with generation-scoped, ordered catalog pages."""
import datetime as dt
import base64
import json
from collections import OrderedDict
import gzip
import hashlib
import http.client
import ipaddress
import io
import itertools
import re
import secrets
import socket
import sqlite3
import ssl
import threading
import time
import unicodedata
from contextlib import closing
from urllib.parse import parse_qs, urlencode, urlunsplit, urldefrag, unquote, urljoin, urlsplit
from xml.parsers import expat

_workers = threading.BoundedSemaphore(3)
_schema = """
CREATE TABLE IF NOT EXISTS cat_state(
    playlist INTEGER PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
    signature TEXT, generation TEXT, pending TEXT, stamp INTEGER, status TEXT, message TEXT,
    amount INTEGER DEFAULT 0, loaded INTEGER DEFAULT 0, classifier INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS cat_item(
    playlist INTEGER REFERENCES playlists(id) ON DELETE CASCADE, generation TEXT, pos INTEGER,
    uid TEXT, name TEXT, group_name TEXT, kind TEXT, logo TEXT, channel TEXT, synopsis TEXT, url TEXT,
    PRIMARY KEY (playlist, generation, pos)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cat_kind ON cat_item(playlist,generation,kind,pos);
CREATE INDEX IF NOT EXISTS cat_group ON cat_item(playlist,generation,group_name,pos);
CREATE INDEX IF NOT EXISTS cat_group_kind ON cat_item(playlist,generation,group_name,kind,pos);
CREATE INDEX IF NOT EXISTS cat_uid ON cat_item(playlist,generation,uid);
CREATE TABLE IF NOT EXISTS cat_folder(
    playlist INTEGER REFERENCES playlists(id) ON DELETE CASCADE, generation TEXT, kind TEXT, group_name TEXT, pos INTEGER,
    PRIMARY KEY(playlist,generation,kind,group_name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cat_folder_order ON cat_folder(playlist,generation,kind,pos);
CREATE TABLE IF NOT EXISTS cat_epg(
    playlist INTEGER REFERENCES playlists(id) ON DELETE CASCADE, generation TEXT, channel TEXT, start INTEGER,
    stop INTEGER, title TEXT, description TEXT
);
CREATE INDEX IF NOT EXISTS cat_epg_lookup ON cat_epg(playlist,generation,channel,start);
"""

def ensure_schema(db):
    db.executescript(_schema)
    with db:
        db.execute("BEGIN IMMEDIATE")
        if "classifier" not in {r[1] for r in db.execute("PRAGMA table_info(cat_state)")}:
            db.execute("ALTER TABLE cat_state ADD COLUMN classifier INTEGER NOT NULL DEFAULT 0")
        # This runs during the single player process startup. No worker from the
        # previous process can still own a pending generation. Reclaim on demand.
        db.execute("UPDATE cat_state SET stamp=0 WHERE pending IS NOT NULL")

class SourceError(ValueError):
    pass

def _destination(url, allow_private=False):
    if not isinstance(url, str) or any(ord(c) < 33 for c in url):
        raise SourceError("Endereço de origem inválido.")
    p = urlsplit(url)
    if p.scheme not in ("https", "http") or not p.hostname or p.username is not None or p.password is not None:
        raise SourceError("Use uma URL HTTP ou HTTPS de um servidor público.")
    host = p.hostname.encode("idna").decode()
    port = p.port or (443 if p.scheme == "https" else 80)
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise SourceError("O DNS do provedor não respondeu.") from exc
    for entry in addresses if not allow_private else ():
        ip = ipaddress.ip_address(entry[4][0])
        if (not ip.is_global or ip.is_multicast or
            isinstance(ip, ipaddress.IPv6Address) and (ip.ipv4_mapped or ip.sixtofour or ip.teredo
                or ip in ipaddress.ip_network("64:ff9b::/96"))):
            raise SourceError("O servidor da lista precisa ter um endereço público.")
    if not addresses:
        raise SourceError("Endereço do provedor indisponível.")
    return p, host, port, addresses[0][4][0]

def safe_url(url):
    _destination(url)
    return url

class PublicResponse(io.RawIOBase):
    def __init__(self, response, conn, url):
        self.response = response
        self.conn = conn
        self.url = url

    def readable(self):
        return True

    def readinto(self, buffer):
        n = self.response.readinto(buffer)
        if not n and len(buffer) and self.response.length:
            raise SourceError("O provedor interrompeu o download antes do tamanho anunciado.")
        return n

    def close(self):
        if not self.closed:
            try:
                self.response.close()
            finally:
                self.conn.close()
                super().close()


def open_public(url, timeout=20, *, allow_redirects=True):
    return _open_source(url,timeout,{},False,False,allow_redirects)

def open_media(url, headers, allow_private=False):
    return _open_source(url,20,headers,allow_private,True)

def _open_source(url, timeout, headers, allow_private, media, allow_redirects=True):
    """Connect to the verified address at every redirect hop."""
    for _ in range(6):
        p, host, port, ip = _destination(url,allow_private)
        conn = (http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())
                if p.scheme == "https" else http.client.HTTPConnection(host, port, timeout=timeout))
        conn._create_connection = lambda address, timeout=None, source_address=None: socket.create_connection((ip, port), timeout, source_address)
        target = p.path or "/"
        if p.query:
            target += "?" + p.query
        try:
            conn.request("GET", target, headers={"User-Agent":"HiperApps/1.0", "Connection":"close", "Accept-Encoding":"identity", **headers})
            response = conn.getresponse()
            response.url = url
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader("Location")
                response.close()
                conn.close()
                if not allow_redirects:
                    raise SourceError("Redirecionamento não permitido para esta solicitação.")
                if not location:
                    raise SourceError("Redirecionamento inválido no provedor.")
                url = urljoin(url, location)
                continue
            if not media and response.status != 200:
                code = response.status
                response.close()
                if code in (401, 403):
                    raise SourceError(f"O provedor recusou a solicitação (HTTP {code}). Verifique a autorização da lista com o provedor.")
                raise SourceError(f"O servidor da lista respondeu com HTTP {code}.")
            return PublicResponse(response, conn, url)
        except BaseException:
            conn.close()
            raise
    raise SourceError("O provedor enviou muitos redirecionamentos.")

_attr = re.compile(r'([\w-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^,\s]+))')
def _attrs(text):
    return {m[1].lower(): next((v for v in m.groups()[1:] if v is not None), "") for m in _attr.finditer(text)}

def _extinf(text):
    # Match whole attribute values so commas and apostrophes inside them stay literal.
    attrs = {}
    start = 0
    for match in _attr.finditer(text):
        comma = text.find(",", start, match.start())
        if comma >= 0:
            return attrs, text[comma+1:]
        attrs[match[1].lower()] = next(v for v in match.groups()[1:] if v is not None)
        start = match.end()
    comma = text.find(",", start)
    return attrs, text[comma+1:] if comma >= 0 else ""

def _http_url(base, value):
    if not value:
        return ""
    if value.startswith(("http://","https://")):
        address = value.partition("#")[0]
    else:
        address, _ = urldefrag(urljoin(base, value))
    return address if urlsplit(address).scheme in ("http", "https") else ""

# Keep the provider's group and title verbatim. Normalize only comparison keys.
def _label(value):
    return unicodedata.normalize("NFKD", value.casefold()).encode("ascii", "ignore").decode()

_types = {word: kind for kind, words in (
    ("live", ("live", "tv", "live tv", "tv ao vivo", "ao vivo", "channel", "channels", "canal", "canais")),
    ("films", ("vod", "movie", "movies", "film", "films", "filme", "filmes")),
    ("series", ("serie", "series", "seriado", "seriados", "episode", "episodes", "episodio", "episodios", "tvshow", "tvshows"))
) for word in words}
_series_label = re.compile(r"\b(?:series?|seriados?|temporadas?|episodes?|episodios?)\b")
_movie_label = re.compile(r"\b(?:filmes?|films?|movies?|cinema)\b")
_live_label = re.compile(r"\b(?:canais|canal|channels?|live|tv ao vivo|tv aberta|tv fechada|ao vivo|televisao)\b")
_episode = re.compile(r"(?<![a-z0-9])(?:s\d{1,3}[ ._-]*e(?:p)?\d{1,4}|t\d{1,3}[ ._-]*(?:ep?|cap)\d{1,4}|\d{1,2}x\d{1,3})(?![a-z0-9])", re.I)

def _kind(url, group, name, attrs, source_url=""):
    vod=False
    for field in ("stream-type", "stream_type", "tvg-type", "content-type", "content_type", "media-type", "media_type", "type"):
        raw = attrs.get(field)
        if not raw:
            continue
        value = raw.strip().lower()
        if not value.isascii():
            value=_label(value)
        if value == "vod":
            vod=True
            continue
        declared = _types.get(value)
        if declared and (not vod or declared != "live"):
            return declared
    parts = urlsplit(url)
    segments = [unquote(part).casefold() for part in parts.path.strip("/").split("/")]
    # Xtream's last four segments are type, user, password, stream.
    if (len(segments) >= 4 and segments[-4] in ("live", "movie", "series")
            and re.fullmatch(r"[0-9]+(?:\.[a-z0-9]{1,8})?", segments[-1])):
        if not vod or segments[-4] != "live":
            return _types[segments[-4]]
    for key, values in parse_qs(parts.query).items():
        if key.casefold() in ("stream_type", "content_type", "type"):
            declared = _types.get(_label(values[0]))
            if values[0].strip().lower()=="vod":
                vod=True
            elif declared and (not vod or declared != "live"):
                return declared
    # Xtream legacy live URLs omit /live/. Recognize only exact account
    # paths from the originating get.php URL, never infer from HLS alone.
    source = urlsplit(source_url)
    credentials = parse_qs(source.query)
    raw_segments = [unquote(part) for part in parts.path.strip("/").split("/")]
    source_prefix = [unquote(part) for part in source.path.strip("/").split("/")[:-1]]
    if (not vod and source.path.rsplit("/", 1)[-1].lower() == "get.php"
            and source.hostname == parts.hostname
            and credentials.get("username") and credentials.get("password")
            and raw_segments[:-1] == source_prefix + [credentials["username"][0], credentials["password"][0]]
            and re.fullmatch(r"\d+(?:\.(?:ts|m3u8))?", raw_segments[-1], re.I)):
        return "live"
    # A provider's short media route can be /movie/id, /series/id or /live/id.
    # Never classify by an arbitrary middle segment, which could be an account
    # name or an unrelated directory that happens to say "live".
    if len(segments) == 2 and segments[0] in _types:
        declared = _types[segments[0]]
        if segments[0] == "vod":
            vod = True
        elif not vod or declared != "live":
            return declared
    if _episode.search(name.replace("_", " ")):
        return "series"
    label = _label(group.replace("_", " "))
    series, films = bool(_series_label.search(label)), bool(_movie_label.search(label))
    live = bool(_live_label.search(label))
    if not live and series != films:
        return "series" if series else "films"
    if not vod and live and not series and not films:
        return "live"
    catchup = attrs.get("catchup","").strip().casefold()
    if not vod and not (series or films) and (
            catchup not in ("", "0", "false", "no", "none", "off", "disabled")
            or attrs.get("radio", "").strip().lower() == "true"):
        return "live"
    # An opaque URL or HLS transport alone cannot distinguish a channel from VOD.
    return "unknown"

def _header_guides(attrs, base, guide):
    for attr in ("x-tvg-url", "url-tvg", "tvg-url"):
        for value in re.split(r",(?=\s*(?:https?://|[^,?=&]+\.xml))", attrs.get(attr, ""), flags=re.I):
            address = _http_url(base, value.strip())
            if address and address not in guide:
                guide.append(address)

_order_keys = ("group-order", "category-order", "group-position", "category-position")

def _rows(stream, base, guide, source_url="", orders=None, charset=None):
    meta, name, group, synopsis = {}, "", "", ""
    block_group = ""
    first_line = True
    pending_info = saw_item = has_header = False
    while binary := stream.readline(1024*1024+1):
        if len(binary)>1024*1024:
            raise SourceError("Uma linha da M3U excede 1 MiB. Confira o formato da lista.")
        if first_line and binary.startswith(b"\xef\xbb\xbf"):
            charset = "utf-8-sig"
        first_line = False
        try:
            line = binary.decode(charset or "utf-8")
        except UnicodeDecodeError as exc:
            if charset:
                raise SourceError("O texto da lista diverge da codificação declarada.") from exc
            # Preserve legacy M3U text. M3U8/UTF-8 and ASCII take the fast path above.
            try:
                line = binary.decode("cp1252")
            except UnicodeDecodeError:
                line = binary.decode("latin-1")
        except (LookupError, ValueError) as exc:
            raise SourceError("A codificação declarada pela lista não é suportada.") from exc
        line = line.removeprefix("\ufeff").lstrip().rstrip("\r\n")
        if not line:
            continue
        if line.startswith("#EXTM3U"):
            has_header = True
            _header_guides(_attrs(line),base,guide)
        elif line.startswith("#EXTENC:") and not saw_item:
            charset = line[8:].strip() or None
        elif line.startswith("#EXTINF:"):
            if pending_info:
                raise SourceError("A lista contém uma entrada EXTINF sem endereço de mídia.")
            pending_info = True
            meta, name = _extinf(line[8:])
            group = meta.get("group-title", group)
            synopsis = meta.get("description") or meta.get("tvg-description") or meta.get("plot") or ""
        elif line.startswith("#EXTGRP:"):
            group = line[8:]
            if not pending_info:
                # A standalone group directive starts a block. A directive inside
                # an EXTINF entry applies to that occurrence only.
                block_group = group
        elif line.startswith("#EXTDESC:"):
            synopsis = line[9:].strip()
        elif line.startswith("#EXT-X-SESSION-DATA"):
            continue
        elif line.startswith("#EXT-X-"):
            raise SourceError("Esta URL é um fluxo HLS. Use a URL do catálogo M3U com os nomes dos canais.")
        elif not line.startswith("#"):
            value = line.strip()
            if any(c in value for c in "<>") or any(ord(c)<32 for c in value):
                raise SourceError("A lista contém uma linha de endereço inválida.")
            url = _http_url(base, value)
            if url and (has_header or pending_info or value.startswith(("http://", "https://"))):
                if not urlsplit(url).hostname:
                    raise SourceError("A lista contém um endereço de mídia sem servidor.")
                title = name or meta.get("tvg-name") or ""
                if group and orders is not None:
                    for key in _order_keys:
                        rank = meta.get(key, "").strip()
                        if re.fullmatch(r"[+-]?[0-9]{1,18}", rank):
                            orders.setdefault(group, int(rank))
                            break
                uid = hashlib.sha256(url.encode()).hexdigest()
                yield (uid, title, group, _kind(url, group, title, meta, source_url or base),
                       _http_url(base, meta.get("tvg-logo")), (meta.get("tvg-id") or "").strip() or (meta.get("tvg-name") or "").strip() or title, synopsis, url)
                saw_item = True
            elif pending_info or has_header:
                raise SourceError("A lista contém um endereço de mídia não suportado pelo player.")
            meta, name, group, synopsis = {}, "", block_group, ""
            pending_info = False
    if pending_info:
        raise SourceError("O download terminou antes do endereço da última entrada EXTINF.")
    if not saw_item:
        raise SourceError("A lista não contém canais ou títulos com URLs HTTP/HTTPS.")

def _xmltime(value):
    match = re.fullmatch(r"(\d{8,14})(?:\s*([+-]\d{4}|Z))?", (value or "").strip())
    if not match:
        return None
    try:
        parsed = dt.datetime.strptime(match[1].ljust(14,"0") + (match[2] or "+0000"), "%Y%m%d%H%M%S%z")
        return int(parsed.timestamp())
    except ValueError:
        return None

def _programmes(stream, on_alias=None):
    parser = expat.ParserCreate()
    rows = []
    current, field, buf = None, "", []
    xml_channel = None
    def start(tag, attrs):
        nonlocal current, field, buf, xml_channel
        if tag == "channel":
            xml_channel = attrs.get("id")
        elif tag == "display-name" and xml_channel:
            field, buf = tag, []
        if tag == "programme":
            current = [attrs.get("channel"), _xmltime(attrs.get("start")), _xmltime(attrs.get("stop")), "", ""]
        elif current and tag in ("title", "desc"):
            field, buf = tag, []
    def end(tag):
        nonlocal current, field, xml_channel
        if tag == "display-name" and field == tag:
            if on_alias:
                on_alias("".join(buf).strip(), xml_channel)
            field = ""
        if tag == "channel":
            xml_channel = None
        if current and tag == field:
            index = 3 if tag == "title" else 4
            current[index] = current[index] or "".join(buf)
            field = ""
        if current and tag == "programme":
            if current[0] and current[1] is not None and current[3]:
                rows.append(tuple(current))
            current = None
    def chars(s):
        if field:
            buf.append(s)
    def no_entities(*_):
        raise SourceError("O guia XMLTV contém entidades externas ou personalizadas.")
    parser.EntityDeclHandler = no_entities
    parser.ExternalEntityRefHandler = no_entities
    parser.StartElementHandler, parser.EndElementHandler, parser.CharacterDataHandler = start,end,chars
    while block := stream.read(65536):
        parser.Parse(block,False)
        yield from rows
        rows.clear()
    parser.Parse(b"",True)
    yield from rows

def _stream(response):
    buf = io.BufferedReader(response)
    return gzip.GzipFile(fileobj=buf) if buf.peek(2)[:2] == b"\x1f\x8b" else buf

def _batch(rows, first_size=1000):
    it = iter(rows)
    first = list(itertools.islice(it, first_size))
    if first:
        yield first
    while batch := list(itertools.islice(it, 1000)):
        yield batch

class Superseded(Exception):
    pass

def _touch(db, pid, gen, loaded):
    n = db.execute("UPDATE cat_state SET stamp=?,loaded=? WHERE playlist=? AND pending=?",(int(time.time()),loaded,pid,gen)).rowcount
    if not n:
        raise Superseded

def _discard(db, pid, gen):
    if gen:
        for table in ("cat_epg", "cat_folder", "cat_item"):
            db.execute(f"DELETE FROM {table} WHERE playlist=? AND generation=?", (pid,gen))

def _xtream_guide(url):
    parts = urlsplit(url)
    if parts.path.rsplit("/", 1)[-1].lower() != "get.php":
        return ""
    params = parse_qs(parts.query)
    if not all(params.get(key) for key in ("username","password")):
        return ""
    query = urlencode({key:params[key][0] for key in ("username","password")})
    return urlunsplit((parts.scheme, parts.netloc, parts.path.rsplit("/",1)[0]+"/xmltv.php", query, ""))


_short_slots = threading.BoundedSemaphore(4)
_short_lock = threading.Lock()
_short_attempts = OrderedDict()


def _guide_text(value):
    if not isinstance(value, str):
        return ""
    try:
        decoded = base64.b64decode(value, validate=True).decode("utf-8")
        if decoded and all(c.isprintable() or c in "\t\r\n" for c in decoded):
            return decoded
    except (ValueError, UnicodeError):
        pass
    return value


def short_key(uid):
    # SQLite keeps binary keys distinct from the text IDs supplied by XMLTV.
    return b"xtream:"+uid.encode("utf-8")


def _short_epg(db, scope, playlist_url, item, now):
    """Fill a missing channel guide only for a recognized Xtream playlist."""
    guide = _xtream_guide(playlist_url)
    stream = urlsplit(item["url"])
    match = re.search(r"/(\d+)(?:\.(?:ts|m3u8))?$",stream.path,re.I)
    if not guide or not match or item["kind"] != "live" or stream.hostname != urlsplit(guide).hostname:
        return
    key = (*scope,item["channel"],match[1])
    with _short_lock:
        ts = time.monotonic()
        if _short_attempts.get(key,0)>ts or not _short_slots.acquire(False):
            return
        _short_attempts[key] = ts+90
        _short_attempts.move_to_end(key)
        if len(_short_attempts)>4096:
            _short_attempts.popitem(last=False)
    try:
        parts = urlsplit(guide)
        path = parts.path.rsplit("/",1)[0]+"/player_api.php"
        address = urlunsplit((parts.scheme,parts.netloc,path,parts.query+
                              "&action=get_short_epg&stream_id="+match[1],""))
        with closing(open_public(address,timeout=5)) as response, closing(_stream(response)) as stream:
            data = stream.read(1024*1024+1)
        if len(data)>1024*1024:
            return
        payload = json.loads(data)
        listings = payload.get("epg_listings") if isinstance(payload,dict) else None
        if not isinstance(listings,list):
            return
        events = {}
        for entry in listings:
            if not isinstance(entry,dict):
                continue
            try:
                start = int(entry["start_timestamp"])
                stop = int(entry.get("stop_timestamp") or entry["end_timestamp"])
            except (ValueError,TypeError,KeyError,OverflowError):
                continue
            title = _guide_text(entry.get("title"))
            if title and 0 < start < stop < 2**63 and stop > now:
                events.setdefault(start, (stop,title,_guide_text(entry.get("description"))))
        if events:
            with db:
                db.executemany("""INSERT INTO cat_epg SELECT ?,?,?,?,?,?,?
                    WHERE EXISTS(SELECT 1 FROM cat_state WHERE playlist=? AND generation=?)
                    AND NOT EXISTS(SELECT 1 FROM cat_epg WHERE playlist=? AND generation=? AND channel=? AND start=?)""",
                    ((*scope,short_key(item["uid"]),start,*values,*scope,*scope,short_key(item["uid"]),start)
                     for start,values in events.items()))
    except (ValueError,OSError,EOFError,http.client.HTTPException):
        return
    finally:
        _short_slots.release()


def _load_guides(db, pid, gen, guides):
    if not guides:
        return "A lista não informou uma fonte XMLTV."
    if not db.execute("SELECT 1 FROM cat_item WHERE playlist=? AND generation=? AND kind='live' LIMIT 1",(pid,gen)).fetchone():
        return ""
    db.execute("""CREATE TEMP TABLE guide_stage(channel TEXT,start INTEGER,stop INTEGER,title TEXT,description TEXT,
                  PRIMARY KEY(channel,start)) WITHOUT ROWID""")
    db.execute("CREATE TEMP TABLE guide_keys(name TEXT PRIMARY KEY, title TEXT, alias TEXT) WITHOUT ROWID")
    db.execute("CREATE INDEX guide_keys_title ON guide_keys(title)")
    keys_loaded = False
    failures = 0
    for address in guides:
        aliases = {}
        def remember(name, ident):
            previous = aliases.setdefault(name, ident)
            if previous != ident:
                aliases[name] = None
        with db:
            db.execute("DELETE FROM guide_stage")
        try:
            with closing(open_public(address)) as response, closing(_stream(response)) as stream:
                for batch in _batch(_programmes(stream, remember)):
                    with db:
                        if not _published(db,pid,gen):
                            raise Superseded
                        db.executemany("INSERT OR IGNORE INTO guide_stage VALUES(?,?,?,?,?)",batch)
        except (ValueError,OSError,EOFError,http.client.HTTPException,expat.ExpatError):
            failures += 1
            continue
        # XMLTV permits an omitted stop. Only infer a boundary from the same station.
        with db:
            db.execute("""UPDATE guide_stage AS cur SET stop=(
                       SELECT nxt.start FROM guide_stage nxt WHERE nxt.channel=cur.channel
                       AND nxt.start>cur.start ORDER BY nxt.start LIMIT 1) WHERE stop IS NULL""")
        if not db.execute("SELECT 1 FROM guide_stage LIMIT 1").fetchone():
            continue
        with db:
            if not keys_loaded:
                db.execute("""INSERT INTO guide_keys(name,title)
                              SELECT channel,CASE WHEN min(name)=max(name) THEN min(name) END
                              FROM cat_item INDEXED BY cat_kind WHERE playlist=? AND generation=? AND kind='live' GROUP BY channel""",(pid,gen))
                keys_loaded = True
            db.execute("UPDATE guide_keys SET alias=NULL WHERE alias IS NOT NULL")
            db.executemany("UPDATE guide_keys SET alias=? WHERE name=?", ((ident,name) for name,ident in aliases.items() if ident))
            db.executemany("""UPDATE guide_keys SET alias=? WHERE title=? AND alias IS NULL AND
                           (SELECT count(*) FROM guide_keys WHERE title=?)=1""",
                           ((ident,name,name) for name,ident in aliases.items() if ident))
        matches = db.execute("""SELECT k.name,e.start,e.stop,e.title,e.description
            FROM guide_keys k JOIN guide_stage e ON e.channel=CASE
            WHEN k.alias IS NOT NULL AND NOT EXISTS(SELECT 1 FROM guide_stage WHERE channel=k.name)
            THEN k.alias ELSE k.name END""")
        rows = ((pid,gen,*event) for event in matches)
        for batch in _batch(rows):
            with db:
                db.executemany("""INSERT OR IGNORE INTO refreshed_epg VALUES(?,?,?,?,?,?,?)""",batch)
    if not db.execute("SELECT 1 FROM refreshed_epg LIMIT 1").fetchone():
        return "Guia XMLTV indisponível." if failures else "O XMLTV não contém programas correspondentes aos canais."
    return "Parte das fontes XMLTV ficou indisponível." if failures else ""


_guide_lock = threading.Lock()
_guide_queue = OrderedDict()
_guide_sources = OrderedDict()
_guide_attempts = OrderedDict()
_guide_active = None
_guide_running = False

def _published(db, pid, gen):
    return db.execute("SELECT 1 FROM cat_state WHERE playlist=? AND generation=?",(pid,gen)).fetchone() is not None

def _remember(mapping,key,value,limit):
    mapping[key] = value
    mapping.move_to_end(key)
    if len(mapping)>limit:
        mapping.popitem(last=False)

def _renew_guide(key, url, explicit, guides):
    path,pid,gen = key
    with closing(sqlite3.connect(path,timeout=15)) as db:
        if not _published(db,pid,gen):
            return
        if guides is None:
            # After a service restart only the small header may need rediscovery.
            # Close the source at the header and reuse these URLs for this generation.
            guides = [explicit] if explicit else []
            with closing(open_public(url)) as response, closing(_stream(response)) as stream:
                for _ in range(12):
                    line = stream.readline(65537)
                    if not line or len(line)>65536:
                        break
                    text = line.decode("utf-8-sig","replace").strip()
                    if text.startswith("#EXTM3U"):
                        _header_guides(_attrs(text),response.url,guides)
                        break
                    if text and not text.startswith("#"):
                        break
            if not guides and _xtream_guide(url):
                guides.append(_xtream_guide(url))
            with _guide_lock:
                _remember(_guide_sources,key,tuple(guides),256)
        db.execute("""CREATE TEMP TABLE refreshed_epg(playlist,generation,channel,start,stop,title,description,
                   PRIMARY KEY(playlist,generation,channel,start)) WITHOUT ROWID""")
        message = _load_guides(db,pid,gen,guides)
        with db:
            # A newer playlist claim owns its state/heartbeat. Its predecessor's
            # guide must never replace or postpone that claim.
            if not db.execute("""UPDATE cat_state SET stamp=?,message=? WHERE playlist=? AND generation=?
                              AND pending IS NULL AND status='ready'""",(int(time.time()),message,pid,gen)).rowcount:
                return
            if message and db.execute("SELECT 1 FROM cat_epg WHERE playlist=? AND generation=? LIMIT 1",(pid,gen)).fetchone():
                return
            db.execute("DELETE FROM cat_epg WHERE playlist=? AND generation=?",(pid,gen))
            db.execute("INSERT INTO cat_epg SELECT * FROM refreshed_epg")

def _guide_loop():
    global _guide_active, _guide_running
    while True:
        with _guide_lock:
            if not _guide_queue:
                _guide_active = None
                _guide_running = False
                return
            key,job = _guide_queue.popitem(last=False)
            _guide_active = key
        try:
            _renew_guide(key,*job)
        except Exception:
            # The guide is optional. A transient provider or DB failure cannot
            # roll back a published catalogue or terminate the worker queue.
            with _guide_lock:
                _remember(_guide_attempts,key,time.monotonic()+90,2048)

def _schedule_guide(path,pid,gen,url,explicit,guides=None):
    global _guide_running
    key = (path,pid,gen)
    with _guide_lock:
        if guides is not None:
            _remember(_guide_sources,key,tuple(guides),256)
        if key==_guide_active or key in _guide_queue:
            return True
        if _guide_attempts.get(key,0)>time.monotonic():
            return False
        _remember(_guide_queue,key,(url,explicit,_guide_sources.get(key)),256)
        if not _guide_running:
            _guide_running = True
            try:
                threading.Thread(target=_guide_loop,daemon=True).start()
            except RuntimeError:
                _guide_running = False
                return False
        return True

def _maybe_renew_guide(db, state, pl):
    if state["pending"] or (state["stamp"] or 0)>time.time()-21600:
        return False
    path = db.execute("PRAGMA database_list").fetchone()[2]
    return _schedule_guide(path,pl["id"],state["generation"],pl["url"],pl["epg"])

def _occurrences(db, pid, gen, count, batch):
    # Preserve legacy favourites, history and schedules by keeping the URL hash
    # for its first occurrence. Additional occurrences receive their own UID,
    # including repetitions whose names, groups and media types are identical.
    ids = list(dict.fromkeys(row[0] for row in batch))
    existing = set()
    if count:
        for start in range(0,len(ids),500):
            part = ids[start:start+500]
            placeholders = ",".join("?" for _ in part)
            existing.update(r[0] for r in db.execute("SELECT uid FROM cat_item INDEXED BY cat_uid "
                f"WHERE playlist=? AND generation=? AND uid IN ({placeholders})",(pid,gen,*part)))
    for pos,row in enumerate(batch,count+1):
        uid = row[0]
        if uid in existing:
            # Length-safe JSON encoding keeps delimiters inside provider labels literal.
            label = json.dumps(row[:4], ensure_ascii=False, separators=(",",":")).encode()
            fingerprint = hashlib.sha256(label).digest()
            ordinal = db.execute("""INSERT INTO duplicate_label VALUES(?,1)
                ON CONFLICT(label) DO UPDATE SET amount=amount+1 RETURNING amount""",
                (fingerprint,)).fetchone()[0]
            uid = hashlib.sha256(b"occurrence\0"+fingerprint+str(ordinal).encode()).hexdigest()
        else:
            existing.add(uid)
        yield (pid,gen,pos,uid,*row[1:])

def _import(path, pid, gen, url, guide_url, retain_epg=False):
    db = None
    count, msg = 0, ""
    try:
        db = sqlite3.connect(path, timeout=30)
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("CREATE TEMP TABLE duplicate_label(label BLOB PRIMARY KEY,amount INTEGER) WITHOUT ROWID")
        guide = [guide_url] if guide_url else []
        with closing(open_public(url)) as response, closing(_stream(response)) as stream:
            headers = getattr(getattr(response, "response", None), "headers", None)
            charset = headers.get_content_charset() if headers is not None else None
            rows = _rows(stream,response.url,guide,url,None,charset)
            for batch in _batch(rows, first_size=36):
                folders = {}
                for pos, row in enumerate(batch, count + 1):
                    if row[2]:
                        folders.setdefault(("all", row[2]), pos)
                        folders.setdefault((row[3], row[2]), pos)
                with db:
                    _touch(db,pid,gen,count+len(batch))
                    db.executemany("INSERT INTO cat_item VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        _occurrences(db,pid,gen,count,batch))
                    db.executemany("INSERT OR IGNORE INTO cat_folder VALUES(?,?,?,?,?)",
                        ((pid,gen,kind,group,pos) for (kind,group),pos in folders.items()))
                count += len(batch)
        if not guide:
            fallback = _xtream_guide(url)
            if fallback:
                guide.append(fallback)
        has_live = db.execute("SELECT 1 FROM cat_item WHERE playlist=? AND generation=? AND kind='live' LIMIT 1",
                              (pid,gen)).fetchone() is not None
        # Keep the initial six-hour renewal timer for lists without a guide.
        fetch_guide = bool(guide and has_live)
        msg = "" if guide else "A lista não informou uma fonte XMLTV."
        with _guide_lock:
            _remember(_guide_sources,(path,pid,gen),tuple(guide),256)
        with db:
            _touch(db,pid,gen,count)
            old = db.execute("SELECT generation FROM cat_state WHERE playlist=?", (pid,)).fetchone()[0]
            if retain_epg and old and fetch_guide:
                # Keep the old guide for a same-source refresh until its replacement
                # is complete. The playlist's own live channel key still gates reads.
                db.execute("UPDATE cat_epg SET generation=? WHERE playlist=? AND generation=?",(gen,pid,old))
            db.execute("""UPDATE cat_state SET generation=?,pending=NULL,classifier=2,status='ready',
                       message=?,amount=?,stamp=? WHERE playlist=?""",
                       (gen,msg,count,0 if fetch_guide else int(time.time()),pid))
            _discard(db,pid,old)
    except Exception as exc:
        if db is None:
            return
        msg = str(exc) if isinstance(exc, SourceError) else "A importação foi interrompida. Confira a origem e tente atualizar."
        with db:
            _discard(db,pid,gen)
            db.execute("UPDATE cat_state SET pending=NULL,status='error',message=? WHERE playlist=? AND pending=?", (msg,pid,gen))
    else:
        # XMLTV runs in its own bounded queue after the atomic publication. A
        # failure to schedule an optional guide must never discard that publication.
        if fetch_guide:
            _schedule_guide(path,pid,gen,url,guide_url,guide)
    finally:
        if db is not None:
            db.close()
        _workers.release()

def _state(db, pl, refresh=False):
    pid, url, guide = pl["id"], pl["url"], pl["epg"] or ""
    signature = hashlib.sha256((url+"\0"+guide).encode()).hexdigest()
    state = db.execute("SELECT * FROM cat_state WHERE playlist=?", (pid,)).fetchone()
    def reusable(row):
        if not row or row["signature"] != signature:
            return False
        if row["pending"]:
            return (row["stamp"] or 0) >= time.time()-3600
        # Rebuild older cached folder positions on first access.
        old_cache = row["classifier"] != 2
        return not refresh and (row["status"] == "error" or
                                (row["generation"] and not old_cache))
    if reusable(state):
        return state
    if not _workers.acquire(blocking=False):
        if refresh:
            raise SourceError("Todas as importações estão ocupadas. Tente atualizar novamente em instantes.")
        if state and state["generation"] and state["signature"] == signature:
            return {**dict(state), "pending":None, "status":"queued", "loaded":0,
                    "message":"Aguardando uma importação disponível."}
        return None
    gen = None
    try:
        # Claim under the SQLite writer lock to avoid concurrent duplicate imports.
        db.execute("INSERT OR IGNORE INTO cat_state(playlist,classifier) VALUES(?,1)", (pid,))
        state = db.execute("SELECT * FROM cat_state WHERE playlist=?", (pid,)).fetchone()
        if reusable(state):
            db.commit()
            _workers.release()
            return state
        gen = "src5-" + secrets.token_hex(12)
        retain_epg = state["signature"] == signature and state["status"] == "ready"
        if state["generation"] and state["signature"] != signature:
            _discard(db,pid,state["generation"])
            db.execute("UPDATE cat_state SET generation=NULL,amount=0 WHERE playlist=?",(pid,))
        if state["pending"] and state["pending"] != state["generation"]:
            _discard(db,pid,state["pending"])
        db.execute("UPDATE cat_state SET classifier=CASE WHEN classifier=0 THEN -1 ELSE classifier END,signature=?,pending=?,stamp=?,status='loading',message='',loaded=0 WHERE playlist=?",
                   (signature,gen,int(time.time()),pid))
        db.commit()
        path = db.execute("PRAGMA database_list").fetchone()[2]
        threading.Thread(target=_import,args=(path,pid,gen,url,guide,retain_epg),daemon=True).start()
    except Exception:
        db.rollback()
        _workers.release()
        if gen:
            with db:
                db.execute("UPDATE cat_state SET pending=NULL,status='error',message=? WHERE playlist=? AND pending=?",
                           ("Não foi possível iniciar a importação. Tente atualizar.",pid,gen))
        raise
    return db.execute("SELECT * FROM cat_state WHERE playlist=?", (pid,)).fetchone()

def _number(value, fallback, minimum, maximum):
    try:
        return min(maximum,max(minimum,int(value)))
    except (ValueError,TypeError):
        return fallback

def _group_page(db, scope, kind, after, limit, partial):
    return db.execute("""SELECT group_name,pos FROM cat_folder
        WHERE playlist=? AND generation=? AND kind=? AND pos>? ORDER BY pos LIMIT ?""",
        (*scope,kind,after,limit+1)).fetchall()

def route(handler, db, device, method, path, data, playlist=None):
    if not path.startswith("/api/catalog/"):
        return None
    query = {k: v[0] for k,v in parse_qs(urlsplit(handler.path).query,keep_blank_values=True).items()}
    action = path.rsplit("/",1)[-1]
    if (action == "refresh" and method != "POST") or (action != "refresh" and method != "GET"):
        raise ValueError("Método inválido.")
    pl = playlist or db.execute("SELECT * FROM playlists WHERE id=? AND device_id=?", (device["active_list"],device["id"])).fetchone()
    if not pl:
        raise ValueError("Selecione uma playlist para abrir o catálogo.")
    if action == "status":
        # Older builds could publish a generation and then erase all its rows.
        missing = """playlist=? AND status='ready' AND pending IS NULL AND
            NOT EXISTS (SELECT 1 FROM cat_item WHERE playlist=cat_state.playlist
                        AND generation=cat_state.generation)"""
        if db.execute("SELECT 1 FROM cat_state WHERE "+missing,(pl["id"],)).fetchone():
            with db:
                db.execute("UPDATE cat_state SET signature=NULL,generation=NULL,amount=0 WHERE "+missing,(pl["id"],))
    state = _state(db,pl,action=="refresh")
    if action in ("groups", "items", "play"):
        # A publication may delete the old rows between reading status and reading
        # a page. Pin both SELECTs to one short SQLite snapshot.
        db.execute("SAVEPOINT catalog_page")
        try:
            if state:
                state = db.execute("SELECT * FROM cat_state WHERE playlist=?", (pl["id"],)).fetchone()
            return _catalog_response(db,pl,state,action,query)
        finally:
            db.execute("RELEASE catalog_page")
    return _catalog_response(db,pl,state,action,query)

def _catalog_response(db, pl, state, action, query):
    status = {"status":state["status"] if state else "queued","message":state["message"] if state else "Aguardando uma importação disponível.",
              "loaded":state["loaded"] if state else 0,"amount":state["amount"] if state else 0,"playlist":pl["id"],"name":pl["name"]}
    # During the first import only committed rows of the current source are visible.
    # A refresh of the same source continues serving its published snapshot.
    partial = bool(state and state["pending"] and not state["generation"])
    version = (state["pending"] if partial else state["generation"]) if state else None
    status.update(version=version+":partial" if partial else version, partial=partial,
                  available=status["loaded"] if partial else status["amount"])
    if action in ("refresh","status"):
        return status
    scope = (pl["id"], version)
    after = _number(query.get("after"),0,0,2**63-1)
    limit = _number(query.get("limit"),32,1,100)
    kind = query.get("kind")
    if kind is None:
        kind = "all"
    if kind not in ("live", "series", "films", "all"):
        raise ValueError("Tipo de catálogo inválido.")
    if state and state["classifier"] < 1 and not partial and kind != "all":
        # The old generation remains playable in Explorar after a failed upgrade.
        scope = (pl["id"], None)
    if action == "groups":
        rows = _group_page(db,scope,kind,after,limit,partial)
        return {**status,"last":rows[min(len(rows),limit)-1][1] if rows else after,"groups":[r[0] for r in rows[:limit]],"next":rows[limit-1][1] if len(rows)>limit else None}
    if action == "items":
        where, args = ["playlist=?", "generation=?", "pos>?"], [*scope,after]
        if kind != "all":
            where.append("kind=?")
            args.append(kind)
        if "group" in query:
            where.append("group_name=?")
            args.append(query["group"])
        if query.get("q"):
            where.append("instr(lower(name),lower(?))>0")
            args.append(query["q"])
        if "ids" in query:
            ids = query["ids"].split(",")[:100]
            where.append(f"uid IN ({','.join('?' for _ in ids)})")
            args.extend(ids)
        # Each equality prefix is followed by pos in these existing indexes.
        # A short list of UIDs is cheaper to gather and sort than walking the catalog.
        index = ""
        if "ids" in query:
            index = " INDEXED BY cat_uid"
        elif "group" in query:
            index = " INDEXED BY cat_group_kind" if kind != "all" else " INDEXED BY cat_group"
        elif kind != "all":
            index = " INDEXED BY cat_kind"
        rows = db.execute("SELECT uid AS id,pos,name,group_name,kind,logo,synopsis FROM cat_item"+index+" WHERE "+
                          " AND ".join(where)+" ORDER BY pos ASC LIMIT ?",[*args,limit+1]).fetchall()
        return {**status,"items":[dict(r) for r in rows[:limit]],"next":rows[limit-1]["pos"] if len(rows)>limit else None}
    if "pos" in query:
        item = db.execute("SELECT * FROM cat_item WHERE playlist=? AND generation=? AND pos=? AND uid=?",
                          (*scope,query["pos"],query.get("id"))).fetchone()
        if item is None and action in ("play","epg"):
            # Older clients saved the URL hash plus position for repeated URLs.
            legacy = db.execute("SELECT * FROM cat_item WHERE playlist=? AND generation=? AND pos=?",
                                (*scope,query["pos"])).fetchone()
            if legacy and hashlib.sha256(legacy["url"].encode()).hexdigest() == query.get("id"):
                item = legacy
    else:
        item = db.execute("SELECT * FROM cat_item INDEXED BY cat_uid WHERE playlist=? AND generation=? AND uid=? ORDER BY pos LIMIT 1", (*scope,query.get("id"))).fetchone()
    if not item:
        raise ValueError("Este item não está na playlist selecionada.")
    if action == "play":
        return {"id":item["uid"], **{k:item[k] for k in ("pos","name","group_name","kind","logo","synopsis","url")}, "playlist":pl["id"]}
    if action == "epg":
        if item["kind"] != "live":
            return {"programmes": [], "next": None}
        if partial:
            return {"programmes": [], "next": None, "pending": True}
        guide_loading = not after and state["status"]=="ready" and _maybe_renew_guide(db,state,pl)
        now = int(time.time())
        sql = """SELECT start,stop,title,description FROM cat_epg WHERE playlist=? AND generation=? AND channel=?
                    AND (start>=? OR stop>?) AND start>? ORDER BY start LIMIT ?"""
        args = (*scope,item["channel"],now,now,after,limit+1)
        rows = db.execute(sql,args).fetchall()
        if not rows:
            short_args = (*scope,short_key(item["uid"]),now,now,after,limit+1)
            rows = db.execute(sql,short_args).fetchall()
            if not rows and guide_loading:
                return {"programmes":[],"next":None,"pending":True}
            if not rows and not after and state["status"]=="ready":
                _short_epg(db,scope,pl["url"],item,now)
                rows = db.execute(sql,short_args).fetchall()
        return {"programmes":[dict(r) for r in rows[:limit]],"next":rows[limit-1]["start"] if len(rows)>limit else None}
    raise ValueError("Recurso de catálogo desconhecido.")
