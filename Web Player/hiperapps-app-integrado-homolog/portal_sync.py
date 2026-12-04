"""Integração opt-in do HiperApps TV com o portal HIPERAPPS V1.

O aplicativo original continua operando sem alterações quando HIPER_PORTAL_API
não estiver definido. Ao habilitar, o portal V1 torna-se a fonte da MAC,
licença e playlists. Comunicação privada no backend, nunca no JavaScript.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from ipaddress import ip_address
from http.cookies import SimpleCookie

API = os.environ.get('HIPER_PORTAL_API', '').rstrip('/')
PUBLIC = os.environ.get('HIPER_PORTAL_PUBLIC_URL', '').rstrip('/')
_SYNC_SECONDS = int(os.environ.get('HIPER_PORTAL_SYNC_SECONDS', '20'))
_SYNC_SECONDS = max(0, min(_SYNC_SECONDS, 300))
_cache = {}
_lock = threading.RLock()
_ALLOWED = {'TESTE': 'trial', 'PROVEDOR': 'partner', 'ANUAL': 'annual', 'VITALICIO': 'lifetime', 'EXPIRADO': 'expired'}
_MAC = re.compile(r'^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$')


class PortalError(Exception):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


def enabled():
    return bool(API)


def _origin(base, allow_loopback_http=False):
    if not base:
        return ''
    p = urllib.parse.urlsplit(base)
    if not p.netloc or p.username or p.password or p.path not in ('', '/') or p.query or p.fragment:
        raise RuntimeError('A URL do portal precisa ser apenas uma origem HTTPS, sem caminho ou credenciais.')
    if p.scheme == 'https':
        return base.rstrip('/')
    if allow_loopback_http and p.scheme == 'http' and p.hostname:
        try:
            is_loopback = ip_address(p.hostname).is_loopback
        except ValueError:
            is_loopback = p.hostname == 'localhost'
        if is_loopback:
            return base.rstrip('/')
    raise RuntimeError('HIPER_PORTAL_API precisa usar HTTPS ou HTTP de loopback (127.0.0.1).')


if API:
    API = _origin(API, allow_loopback_http=True)
if PUBLIC:
    PUBLIC = _origin(PUBLIC, allow_loopback_http=True)


def ensure_schema(db):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS portal_links(
       device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
       installation_token TEXT NOT NULL,
       last_synced INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS portal_playlist_links(
       device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
       remote_id INTEGER NOT NULL,
       local_id INTEGER NOT NULL UNIQUE REFERENCES playlists(id) ON DELETE CASCADE,
       PRIMARY KEY(device_id,remote_id)
    );
    ''')


def is_linked(db, device_id):
    return db.execute('SELECT 1 FROM portal_links WHERE device_id=?',(device_id,)).fetchone() is not None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward an installation token to a different host on redirect.
        return None


def _request(endpoint, token=None, data=None, client_ip=None):
    method = 'POST' if data is not None else 'GET'
    body = json.dumps(data).encode('utf-8') if data is not None else None
    headers = {'Accept': 'application/json'}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    if endpoint.split('?',1)[0] == '/api/tv/bootstrap':
        headers['X-Playlist-Pages'] = '1'
    if client_ip and API.startswith(('http://127.0.0.1:', 'http://localhost:')):
        headers['X-Forwarded-For']=str(ip_address(client_ip))
    if token:
        headers['x-installation-token'] = token
    req = urllib.request.Request(API + endpoint, data=body, headers=headers, method=method)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    try:
        response = opener.open(req, timeout=8)
    except urllib.error.HTTPError as exc:
        if exc.code == 403:
            payload = _read_json(exc)
            if payload.get('error') == 'LICENCA_EXPIRADA':
                return payload
        if exc.code in (400, 401):
            raise PortalError('Dispositivo não reconhecido pelo portal. Solicite recuperação ao suporte.', 401) from None
        raise PortalError('Falha na API de ativação. Tente novamente.', 503) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise PortalError('Não foi possível consultar o portal. Verifique o serviço de ativação.') from None
    with response:
        return _read_json(response)


def _provider_post(endpoint, data, client_ip, headers=None):
    # Fixed configured origin, no proxy or redirects. Neither upstream bodies nor
    # cookie values are included in client-facing errors.
    hdr = {'Accept': 'application/json', 'Content-Type': 'application/json', 'Origin': API}
    if headers:
        hdr.update(headers)
    host = urllib.parse.urlsplit(API).hostname
    if host in ('127.0.0.1', 'localhost', '::1'):
        hdr['X-Forwarded-For'] = str(ip_address(client_ip))
    req = urllib.request.Request(API + endpoint, data=json.dumps(data).encode('utf-8'),
                                 headers=hdr, method='POST')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    try:
        with opener.open(req, timeout=10) as response:
            return _read_json(response), response.headers
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
        messages = {
            401: 'O portal recusou a identificação do dispositivo.',
            403: 'O portal não autorizou esta operação.',
            404: 'Código de provedor inválido ou desativado.',
            422: 'O portal recusou os dados do provedor ou da lista.',
            429: 'Muitas tentativas. Aguarde um minuto.'
        }
        raise PortalError(messages.get(status, 'Falha ao consultar o portal de ativação.'),
                          status if status in messages else 503) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise PortalError('Não foi possível consultar o portal de ativação.') from None


def activate_tv_provider(db, device, key, code, ip, verify_credentials):
    link = db.execute('SELECT installation_token FROM portal_links WHERE device_id=?',
                      (device['id'],)).fetchone()
    if not enabled() or not link:
        raise PortalError('Instalação não vinculada.', 403)
    logged, headers = _provider_post('/api/login', {'mac':device['mac'], 'key':key}, ip)
    cookie = SimpleCookie()
    for header in headers.get_all('Set-Cookie', []):
        cookie.load(header)
    session = cookie.get('hatv_lab_session')
    if not session or not re.fullmatch(r'[A-Za-z0-9_-]{24,256}', session.value):
        raise PortalError('O portal não retornou uma sessão válida.')
    # The cookie travels only to the origin pinned in API. A Secure cookie may
    # travel over HTTP only inside the configured, validated loopback binding.
    auth = {'Cookie': 'hatv_lab_session=' + session.value}
    try:
        csrf = logged.get('csrf')
        if (not isinstance(csrf, str) or not re.fullmatch(r'[A-Za-z0-9_-]{24,256}', csrf)
                or (logged.get('device') or {}).get('mac') != device['mac']):
            raise PortalError('O portal não confirmou a sessão deste dispositivo.')
        auth['X-CSRF-Token'] = csrf
        provider, _ = _provider_post('/api/tv/provider-origin', {'code':code}, ip,
                                     {**auth, 'X-Installation-Token':link['installation_token']})
        dns, name = provider.get('dns'), provider.get('name')
        if not isinstance(dns, str) or not isinstance(name, str) or not name.strip():
            raise PortalError('Cadastro do provedor inválido.')
        base = urllib.parse.urlsplit(dns)
        if (base.scheme != 'https' or not base.hostname or base.username is not None or
                base.password is not None or base.query or base.fragment):
            raise PortalError('O provedor precisa de um endereço HTTPS válido.')
        url = verify_credentials(dns.rstrip('/'))
        payload = {'mac':device['mac'], 'provider_code':code, 'name':name.strip()[:70], 'url':url}
        result, _ = _provider_post('/api/provider/activate-with-playlist', payload, ip, auth)
        remote_id = result.get('playlist_id')
        if type(remote_id) is not int or remote_id < 1 or not result.get('ok'):
            raise PortalError('O portal não confirmou a playlist.')
    finally:
        try:
            _provider_post('/api/logout', {}, ip, auth)
        except PortalError:
            pass  # Best effort; the temporary session also has a server-side expiry.
    sync(db, device, force=True)
    item = db.execute("""SELECT l.local_id FROM portal_playlist_links l
                         JOIN devices d ON d.id=l.device_id
                         JOIN playlists p ON p.id=l.local_id AND p.device_id=d.id
                         WHERE d.id=? AND l.remote_id=? AND p.url<>''
                           AND (d.expires IS NULL OR julianday(d.expires)>julianday('now'))
                           AND (p.expires IS NULL OR julianday(p.expires)>julianday('now'))""",
                      (device['id'], remote_id)).fetchone()
    if not item:
        raise PortalError('O portal ainda não disponibilizou a playlist. Tente novamente.')
    # Selecting does not unlock a protected list. The normal selection screen
    # still asks for its separate password before any URL is disclosed or played.
    db.execute('UPDATE devices SET active_list=? WHERE id=?', (item['local_id'], device['id']))
    return {'ok':True, 'id':item['local_id']}


def _read_json(stream):
    try:
        raw = stream.read(16 * 1024 * 1024 + 1)
        if len(raw) > 16 * 1024 * 1024:
            raise ValueError('payload too large')
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError('json object required')
        return result
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
        raise PortalError('Resposta inesperada do servidor de ativação.') from None


def register(db, password_hash, stamp, now, client_ip=None):
    result = _request('/api/device/register', data={}, **({'client_ip':client_ip} if client_ip else {}))
    mac = str(result.get('mac', '')).upper()
    key = str(result.get('device_key', ''))
    secret = result.get('installation_token')
    if not _MAC.fullmatch(mac) or not re.fullmatch(r'\d{6}', key) or not isinstance(secret, str) or len(secret) < 24:
        raise PortalError('Cadastro retornou identificadores inválidos.')
    days = int(result.get('trial_days', 2))
    if days < 0 or days > 3650:
        raise PortalError('Período de teste inválido no portal.')
    c = db.execute('INSERT INTO devices(mac,key_hash,created,plan,expires) VALUES(?,?,?,?,?)',
                   (mac, password_hash(key), stamp(now()), 'trial', stamp(now() + timedelta(days=days))))
    db.execute('INSERT INTO portal_links(device_id,installation_token) VALUES(?,?)',
               (c.lastrowid, secret))
    return {'mac': mac, 'key': key, 'device_id': c.lastrowid}


def _expiry(remote):
    text = remote.get('expires')
    if not text:
        return None
    try:
        return datetime.strptime(text, '%d/%m/%Y %H:%M UTC').replace(tzinfo=timezone.utc).isoformat(timespec='seconds')
    except (ValueError, TypeError):
        raise PortalError('Validade não reconhecida na API de ativação.') from None


def _playlist_url(item):
    kind = item['kind']
    addr = str(item.get('url') or '')
    if kind == 'm3u':
        candidate = addr
    elif kind == 'xc':
        p = urllib.parse.urlsplit(addr)
        if not p.scheme or not p.hostname:
            raise PortalError('Lista Xtream sem endereço de servidor.')
        path = p.path.rstrip('/')
        if not path.endswith('/get.php'):
            path = (path or '') + '/get.php'
        qs = urllib.parse.urlencode({'username': item.get('username') or '',
                                     'password': item.get('password') or '',
                                     'type': 'm3u_plus', 'output': 'm3u8'})
        candidate = urllib.parse.urlunsplit((p.scheme,p.netloc,path,qs,''))
    else:
        raise PortalError('Tipo de lista incompatível com este player.')
    p = urllib.parse.urlsplit(candidate)
    if p.scheme not in ('http','https') or not p.hostname or p.username or p.password:
        raise PortalError('Endereço da lista inválido recebido do portal.')
    return candidate


def _optional_guide(item):
    value = item.get("epg_url",item.get("epg"))
    if not isinstance(value,str):
        return None
    value = value.strip()
    if not value:
        return ""
    try:
        parts = urllib.parse.urlsplit(value)
        if (parts.scheme in ("http","https") and parts.hostname and parts.username is None
                and parts.password is None and not any(ord(c)<33 for c in value)):
            return value
    except ValueError:
        pass
    return None


def _transfer_local_state(db, device, previous_macs):
    if not isinstance(previous_macs,list) or len(previous_macs)>1000 or any(not isinstance(m,str) or not _MAC.fullmatch(m) or m==device['mac'] for m in previous_macs) or len(set(previous_macs))!=len(previous_macs):
        raise PortalError('Historico de transferencia invalido.')
    if not previous_macs:return []
    moved=[]
    for mac in previous_macs:
        former=db.execute('SELECT d.id,d.plan,d.expires,d.active_list FROM devices d JOIN portal_links p ON p.device_id=d.id WHERE d.mac=?',(mac,)).fetchone()
        if not former:continue
        old_id=former['id']; new_id=device['id']
        if former['plan']=='expired' and former['expires']=='1970-01-01T00:00:00+00:00' and former['active_list'] is None:
            continue
        # A destination with conflicting mirrors must not silently overwrite or delete old data.
        conflict=db.execute('SELECT 1 FROM portal_playlist_links a JOIN portal_playlist_links b ON a.remote_id=b.remote_id WHERE a.device_id=? AND b.device_id=? LIMIT 1',(old_id,new_id)).fetchone()
        if conflict:raise PortalError('Transferencia pendente: conflito de playlists locais. Contate o administrador.',409)
        db.execute('UPDATE playlists SET device_id=? WHERE device_id=?',(new_id,old_id))
        db.execute('UPDATE portal_playlist_links SET device_id=? WHERE device_id=?',(new_id,old_id))
        db.execute('UPDATE schedules SET device_id=? WHERE device_id=?',(new_id,old_id))
        db.execute('UPDATE vod_reminders SET device_id=? WHERE device_id=?',(new_id,old_id))
        db.execute('UPDATE orders SET device_id=? WHERE device_id=?',(new_id,old_id))
        db.execute('DELETE FROM recording_tickets WHERE device_id=?',(old_id,))
        db.execute('DELETE FROM sessions WHERE device_id=?',(old_id,))
        db.execute('UPDATE devices SET plan=?,expires=?,active_list=NULL WHERE id=?',('expired','1970-01-01T00:00:00+00:00',old_id))
        moved.append(old_id)
    return moved


def sync(db, device, *, force=False):
    """Sincronização autoritativa. Falha fechada: sem API, sem acesso ao player."""
    if not enabled() or not is_linked(db, device['id']):
        return device
    with _lock:
        # Read after acquiring the synchronization lock; another transfer may have revoked this row.
        device=db.execute('SELECT * FROM devices WHERE id=?',(device['id'],)).fetchone()
        if not device:raise PortalError('Dispositivo nao encontrado.',401)
        ts = time.monotonic()
        if not force and ts - _cache.get(device['id'], -1e100) < _SYNC_SECONDS:
            return device
        link = db.execute('SELECT installation_token FROM portal_links WHERE device_id=?', (device['id'],)).fetchone()
        if not link:
            raise PortalError('Instalação não encontrada no portal.', 401)
        response = _request('/api/tv/bootstrap', token=link['installation_token'])
        cursor = 0
        while response.get('next') is not None:
            following = response['next']
            if type(following) is not int or following <= cursor or not isinstance(response.get('playlists'), list):
                raise PortalError('Página de playlists inválida.')
            cursor = following
            page = _request('/api/tv/bootstrap?after='+str(cursor), token=link['installation_token'])
            if page.get('error') == 'LICENCA_EXPIRADA':
                response = page
                break
            if page.get('device') != response.get('device') or not isinstance(page.get('playlists'), list):
                raise PortalError('O cadastro mudou durante a sincronização. Tente novamente.')
            response['playlists'].extend(page['playlists'])
            response['next'] = page.get('next')
        summary = response.get('device')
        if not isinstance(summary, dict) or summary.get('mac', '').upper() != device['mac']:
            raise PortalError('Identificação recebida do portal não corresponde a esta instalação.')
        status = str(summary.get('status', '')).upper()
        if status not in _ALLOWED:
            raise PortalError('Estado de licença não reconhecido.')
        if response.get('error') not in (None, 'LICENCA_EXPIRADA'):
            raise PortalError('Resposta de licença inválida.')
        if response.get('error') == 'LICENCA_EXPIRADA' and status != 'EXPIRADO':
            raise PortalError('Resposta de licença inconsistente.')
        expires = _expiry(summary)
        if status == 'EXPIRADO' and (not expires or datetime.fromisoformat(expires)>datetime.now(timezone.utc)):
            expires = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat(timespec='seconds')
        if status not in ('VITALICIO','EXPIRADO') and not expires:
            raise PortalError('Licença sem prazo na API do portal.')
        # Only an explicit list authorizes reconciliation of the local mirrors.
        # The portal legitimately omits it when a device license has expired.
        items = response.get('playlists', [] if status == 'EXPIRADO' else None)
        if not isinstance(items, list):
            raise PortalError('Relação de playlists ausente ou inválida na resposta do portal.')
        # Verifica todo o JSON antes de iniciar a atualização do banco.
        prepared=[]
        remote_ids=set()
        if status != 'EXPIRADO':
            for item in items:
                if not isinstance(item,dict) or not isinstance(item.get('id'),int) or item['id'] < 1 or item['id'] in remote_ids:
                    raise PortalError('Identificador de playlist inválido no portal.')
                remote_ids.add(item['id'])
                if not isinstance(item.get('name'),str) or not item['name'].strip():
                    raise PortalError('Nome de playlist inválido.')
                expired = item.get('error') == 'LISTA_EXPIRADA'
                if item.get('error') and not expired:
                    raise PortalError('Erro de lista não reconhecido.')
                url = '' if expired else _playlist_url(item)
                epg = _optional_guide(item)
                prepared.append((item['id'], item['name'][:200], url, expired, epg))
        moved=_transfer_local_state(db,device,summary.get('previous_macs',[]))
        for remote_id, name, url, expired, epg in prepared:
            linkrow = db.execute('SELECT local_id FROM portal_playlist_links WHERE device_id=? AND remote_id=?',
                                 (device['id'],remote_id)).fetchone()
            expiry = (datetime.now(timezone.utc)-timedelta(seconds=5)).isoformat(timespec='seconds') if expired else None
            if linkrow:
                # Listas já importadas mantêm seu URL antigo durante estado expirado,
                # mas o acesso é bloqueado pela expiração da lista.
                if expired:
                    db.execute('UPDATE playlists SET name=?,expires=? WHERE id=? AND device_id=?',
                               (name,expiry,linkrow['local_id'],device['id']))
                else:
                    db.execute('UPDATE playlists SET name=?,url=?,expires=?,epg=COALESCE(?,epg) WHERE id=? AND device_id=?',
                               (name,url,None,epg,linkrow['local_id'],device['id']))
            else:
                new_id = db.execute('INSERT INTO playlists(device_id,name,url,epg,expires,password_hash) VALUES(?,?,?,?,?,?)',
                                    (device['id'],name,url,epg or '',expiry,'')).lastrowid
                db.execute('INSERT INTO portal_playlist_links(device_id,remote_id,local_id) VALUES(?,?,?)',
                           (device['id'],remote_id,new_id))
        if status != 'EXPIRADO':
            previous = db.execute('SELECT remote_id,local_id FROM portal_playlist_links WHERE device_id=?',
                                  (device['id'],)).fetchall()
            for r in previous:
                if r['remote_id'] not in remote_ids:
                    db.execute('DELETE FROM playlists WHERE id=? AND device_id=?',(r['local_id'],device['id']))
        # Preserve the user's local selection if it is still owned, mirrored and valid.
        local_active = None
        if status != 'EXPIRADO':
            rows=db.execute('SELECT p.id,p.url,p.expires,p.password_hash,l.remote_id FROM playlists p JOIN portal_playlist_links l ON l.local_id=p.id AND l.device_id=p.device_id WHERE p.device_id=? ORDER BY p.id',(device['id'],)).fetchall()
            valid=[r for r in rows if r['url'] and not r['expires']]
            # Another request may have committed a local choice while the portal
            # was responding. Use the selection visible to this reconciliation.
            active_id = db.execute('SELECT active_list FROM devices WHERE id=?', (device['id'],)).fetchone()[0]
            current=next((r for r in valid if r['id']==active_id),None)
            first=next((r for r in valid if not r['password_hash']),None)
            selected=current or first
            if selected:local_active=selected['id']
        db.execute('UPDATE devices SET plan=?,expires=?,active_list=? WHERE id=?',
                   ('trial' if status=='EXPIRADO' and summary.get('expired_trial') is True else _ALLOWED[status],expires,local_active,device['id']))
        db.execute('UPDATE portal_links SET last_synced=? WHERE device_id=?',(int(time.time()),device['id']))
        db.commit()
        for former_id in moved:_cache.pop(former_id,None)
        _cache[device['id']]=ts
        return db.execute('SELECT * FROM devices WHERE id=?',(device['id'],)).fetchone()


def clear_cache():
    _cache.clear()

def movie_metadata(db, device, title, year=None, kind="films"):
    """Busca sinopse no portal sem expor o token TMDB ao navegador."""
    if not enabled() or not is_linked(db, device['id']):
        return {'found': False}
    link=db.execute('SELECT installation_token FROM portal_links WHERE device_id=?',(device['id'],)).fetchone()
    if not link:return {'found':False}
    payload={'title':str(title)[:220], 'kind':'series' if kind=='series' else 'films'}
    if isinstance(year,int):payload['year']=year
    try:return _request('/api/tv/movie-metadata',token=link['installation_token'],data=payload)
    except PortalError:return {'found':False}
