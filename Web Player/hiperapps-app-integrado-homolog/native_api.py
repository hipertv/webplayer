"""Small Roku adapter over the existing player/portal session and catalogue APIs."""
import hashlib
import re
import threading
import time
from http.cookies import SimpleCookie

_registration_lock = threading.Lock()
_config_lock = threading.Lock()
_config = None
_config_time = 0.0
SESSION_SECONDS = 30 * 86400


def ensure_schema(db):
    db.execute('''CREATE TABLE IF NOT EXISTS roku_sessions(
        token_hash TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,
        issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)''')
    db.execute('''CREATE TABLE IF NOT EXISTS roku_devices(
        device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL)''')


def valid_session(db, token_hash):
    native = db.execute('SELECT expires_at FROM roku_sessions WHERE token_hash=?', (token_hash,)).fetchone()
    return not native or native['expires_at'] > int(time.time())


def _issue(db, device, server):
    ts = int(time.time())
    # Only native tokens are pruned. Web sessions are untouched.
    db.execute('DELETE FROM sessions WHERE token IN (SELECT token_hash FROM roku_sessions WHERE expires_at<=?)', (ts,))
    db.execute('DELETE FROM sessions WHERE token IN ('
               'SELECT r.token_hash FROM roku_sessions r JOIN sessions s ON s.token=r.token_hash '
               'WHERE s.device_id=? ORDER BY r.issued_at DESC, r.rowid DESC LIMIT -1 OFFSET 4)', (device['id'],))
    result = server['issue'](db, device)
    db.execute('INSERT INTO roku_sessions VALUES(?,?,?)', (server['digest'](result['token']), ts, ts + SESSION_SECONDS))
    db.execute('INSERT OR IGNORE INTO roku_devices VALUES(?,?)', (device['id'], ts))
    return result


def register(db, data, ip, server):
    Problem, portal = server['Problem'], server['portal_sync']
    secret = data.get('installation_secret')
    if not isinstance(secret, str) or not re.fullmatch(r'[0-9a-f]{64}', secret):
        raise Problem(400, 'Identificação da instalação Roku inválida.')
    if not portal.enabled():
        raise Problem(503, 'Configure o portal integrado para usar o Roku.')
    server['rate'](db, 'roku-register:' + ip, 40, 3600)
    with _registration_lock:
        # Same random secret is reused after a lost response. Portal stores only
        # its digest and Fernet-encrypted identity, and checks reset/revocation.
        identity = portal._request('/api/roku/register', data={'installation_secret': secret}, client_ip=ip)
        mac, key, install = identity.get('mac'), identity.get('device_key'), identity.get('installation_token')
        days = identity.get('trial_days')
        if (not isinstance(mac, str) or not re.fullmatch(r'(?:[0-9A-F]{2}:){5}[0-9A-F]{2}', mac)
                or not isinstance(key, str) or not re.fullmatch(r'[0-9]{6}', key)
                or not isinstance(install, str) or not 24 <= len(install) <= 256
                or type(days) is not int or not 0 <= days <= 3650):
            raise Problem(502, 'Resposta de cadastro do portal inválida.')
        db.execute('BEGIN IMMEDIATE')
        device = db.execute('SELECT * FROM devices WHERE mac=?', (mac,)).fetchone()
        if device:
            linked = db.execute('SELECT installation_token FROM portal_links WHERE device_id=?', (device['id'],)).fetchone()
            if not linked or linked['installation_token'] != install or not server['matches_password'](key, device['key_hash']):
                raise Problem(409, 'A identidade foi alterada. Solicite recuperação ao administrador.')
        else:
            from datetime import timedelta
            ident = db.execute('INSERT INTO devices(mac,key_hash,created,plan,expires) VALUES(?,?,?,?,?)',
                               (mac, server['password_hash'](key), server['stamp'](server['now']()), 'trial',
                                server['stamp'](server['now']() + timedelta(days=days)))).lastrowid
            db.execute('INSERT INTO portal_links(device_id,installation_token) VALUES(?,?)', (ident, install))
            device = db.execute('SELECT * FROM devices WHERE id=?', (ident,)).fetchone()
        db.commit()
        device = portal.sync(db, device, force=True)
        return {'mac': mac, 'key': key, **_issue(db, device, server)}


def login(db, data, ip, server):
    Problem, portal = server['Problem'], server['portal_sync']
    server['rate'](db, 'roku-auth:' + ip, 20, 900)
    mac, key = data.get('mac'), data.get('key')
    if not isinstance(mac, str) or not isinstance(key, str):
        raise Problem(401, 'Confira a MAC e a chave do dispositivo.')
    mac = mac.upper().strip().replace('-', ':')
    if not re.fullmatch(r'(?:[0-9A-F]{2}:){5}[0-9A-F]{2}', mac) or not re.fullmatch(r'[0-9]{6}', key):
        raise Problem(401, 'Confira a MAC e a chave do dispositivo.')
    d = db.execute('SELECT * FROM devices WHERE mac=?', (mac,)).fetchone()
    if not d or not portal.enabled() or not portal.is_linked(db, d['id']):
        raise Problem(401, 'Identidade não localizada. Solicite recuperação ao administrador.')
    # The portal is authoritative even if the key was reset there after a restore.
    logged, headers = portal._provider_post('/api/login', {'mac': mac, 'key': key}, ip)
    cookie = SimpleCookie()
    for value in headers.get_all('Set-Cookie', []):
        cookie.load(value)
    session = cookie.get('hatv_lab_session')
    csrf = logged.get('csrf')
    if (not session or not re.fullmatch(r'[A-Za-z0-9_-]{24,256}', session.value)
            or not isinstance(csrf, str) or not re.fullmatch(r'[A-Za-z0-9_-]{24,256}', csrf)
            or (logged.get('device') or {}).get('mac') != mac):
        raise Problem(502, 'O portal não confirmou a identidade.')
    try:
        current = portal.sync(db, d, force=True)
        # Sync also proves the existing installation token still matches the MAC.
        db.execute('UPDATE devices SET key_hash=? WHERE id=?', (server['password_hash'](key), d['id']))
        return {'mac': mac, 'key': key, **_issue(db, current, server)}
    finally:
        try:
            portal._provider_post('/api/logout', {}, ip,
                                  {'Cookie': 'hatv_lab_session=' + session.value, 'X-CSRF-Token': csrf})
        except portal.PortalError:
            pass


def config(server):
    global _config, _config_time
    with _config_lock:
        ts = time.monotonic()
        if _config is not None and ts - _config_time < 30:
            return _config
        portal = server['portal_sync']
        if not portal.enabled():
            raise server['Problem'](503, 'Portal integrado indisponível.')
        result = portal._request('/api/roku/config')
        if result.get('api_version') != '1' or result.get('release') != 'R09':
            raise server['Problem'](503, 'Atualize o portal para habilitar a integração Roku.')
        _config, _config_time = result, ts
        return result


def route(server, db, method, path, data, ip):
    if path == '/api/roku/config' and method == 'GET':
        return config(server)
    if path == '/api/roku/device' and method == 'POST':
        return register(db, data, ip, server)
    if path == '/api/roku/login' and method == 'POST':
        return login(db, data, ip, server)
    raise server['Problem'](404, 'Recurso Roku não encontrado.')
