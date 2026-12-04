"""Verifica formato/validação e sincronização contra API simulada, sem internet."""
import json, os, sys, unittest
from pathlib import Path
from datetime import datetime, timedelta, timezone
from tempfile import TemporaryDirectory
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import portal_sync

class PortalSyncTests(unittest.TestCase):
    def test_url_portal_requires_https_or_localhost(self):
        self.assertEqual(portal_sync._origin('http://127.0.0.1:18999',True),'http://127.0.0.1:18999')
        with self.assertRaises(RuntimeError):
            portal_sync._origin('http://203.0.113.47:18999',True)
        with self.assertRaises(RuntimeError):
            portal_sync._origin('https://user:pwd@example.org',True)
    def test_xtream_url(self):
        src={'kind':'xc','url':'https://example.org/base','username':'a&b','password':'pw'}
        self.assertEqual(portal_sync._playlist_url(src),'https://example.org/base/get.php?username=a%26b&password=pw&type=m3u_plus&output=m3u8')
        with self.assertRaises(portal_sync.PortalError):
            portal_sync._playlist_url({'kind':'m3u','url':'file:///etc/passwd'})
    def test_local_mirror_and_license_expiration(self):
        import server
        with TemporaryDirectory(prefix='hiperapps_bridge_test_') as tmp:
            server.DB=str(Path(tmp)/'bridge.sqlite3')
            server.init()
            old_api=portal_sync.API
            old_req=portal_sync._request
            portal_sync.API='http://127.0.0.1:18999'
            state={'status':'TESTE'}
            expiry=(datetime.now(timezone.utc)+timedelta(days=30)).strftime('%d/%m/%Y %H:%M UTC')
            def mock(path,token=None,data=None):
                if path=='/api/device/register':
                    return {'mac':'02:AA:BB:CC:DD:EE','device_key':'123456',
                            'installation_token':'local-test-token-abcdefghijklmnopqrstuvwxyz','trial_days':2}
                if path=='/api/tv/bootstrap':
                    info={'mac':'02:AA:BB:CC:DD:EE','status':state['status'], 'expires':expiry, 'active_playlist_id':17}
                    if state['status']=='EXPIRADO':
                        return {'error':'LICENCA_EXPIRADA','device':info}
                    return {'device':info,'playlists':[{'id':17,'name':'Lista de Teste','kind':'m3u','url':'https://example.org/test.m3u','epg_url':'https://example.org/guide.xml'}]}
                raise AssertionError(path)
            portal_sync._request=mock
            try:
                with server.connect() as db:
                    d0=portal_sync.register(db,server.password_hash,server.stamp,server.now)
                    db.commit()
                    d=db.execute('SELECT * FROM devices WHERE id=?',(d0['device_id'],)).fetchone()
                    state['status']='PROVEDOR'
                    linked=portal_sync.sync(db,d,force=True)
                    result=server.public_device(db,linked,None)
                    self.assertEqual(result['lists'][0]['epg'],'https://example.org/guide.xml')
                    self.assertEqual(result['plan'],'partner')
                    self.assertEqual(result['active_list'],result['lists'][0]['id'])
                    self.assertEqual(result['lists'][0]['url'],'https://example.org/test.m3u')
                    self.assertNotIn('installation_token',json.dumps(result))
                    state['status']='EXPIRADO'
                    linked=portal_sync.sync(db,linked,force=True)
                    result=server.public_device(db,linked,None)
                    self.assertFalse(result['active'])
                    self.assertEqual(result['lists'][0]['url'],'')
            finally:
                portal_sync._request=old_req
                portal_sync.API=old_api
                portal_sync.clear_cache()

if __name__=='__main__': unittest.main(verbosity=2)
