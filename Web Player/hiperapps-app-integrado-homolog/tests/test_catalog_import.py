import hashlib
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import catalog


class CatalogImportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = str(Path(tmp.name) / "cat.sqlite")
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE playlists(id INTEGER PRIMARY KEY,device_id INTEGER,url TEXT,epg TEXT,name TEXT);
            INSERT INTO playlists VALUES(1,1,'https://fixture.test/catalog','https://fixture.test/guide','Teste');
        """)
        catalog.ensure_schema(self.db)
        self.pl = self.db.execute("SELECT * FROM playlists").fetchone()
        self.urls = ["https://fixture.test/%s/%d" % (("live","movie","series")[i % 3], i)
                     for i in range(2105)]
        self.urls[100] = self.urls[1]  # Same URL at different positions belongs to the list twice.

    def request(self, action):
        path = "/api/catalog/" + action
        return catalog.route(SimpleNamespace(path=path), self.db, {"active_list":1,"id":1},
                             "GET",path.split("?")[0],{},self.pl)

    def run_import(self, payload=None, inspect=None, guide=b"<tv/>", gen="one"):
        sig = hashlib.sha256((self.pl["url"]+"\0"+self.pl["epg"]).encode()).hexdigest()
        self.db.execute("""INSERT INTO cat_state(playlist,signature,pending,status,stamp,loaded) VALUES(1,?,?,'loading',strftime('%s','now'),0)
            ON CONFLICT(playlist) DO UPDATE SET pending=excluded.pending,status='loading',loaded=0""",(sig,gen))
        self.db.commit()
        if payload is None:
            payload = ("#EXTM3U\n" + "".join(f'#EXTINF:-1 group-title="G{i%5}",T{i}\n{u}\n'
                                            for i,u in enumerate(self.urls))).encode()
        inspected = []
        def origin(url):
            if url == self.pl["epg"] and inspect:
                inspected.append(inspect())
            source = io.BytesIO(guide if url == self.pl["epg"] else payload)
            source.url = url
            return source
        # Run synchronously, using the same semaphore ownership as _state.
        self.assertTrue(catalog._workers.acquire(False))
        with patch.object(catalog, "open_public", origin):
            catalog._import(self.path, 1, gen, self.pl["url"], self.pl["epg"])
        return inspected

    def test_progress_and_full_integrity(self):
        def during_guide():
            status = self.request("status")
            item = self.request("items?limit=1")["items"][0]
            return status["partial"],status["available"],self.request("play?id="+item["id"])["url"],self.request("epg?id="+item["id"])["pending"]
        self.assertEqual(self.run_import(inspect=during_guide),[(True,len(self.urls),self.urls[0],True)])
        rows = self.db.execute("SELECT url FROM cat_item ORDER BY pos").fetchall()
        self.assertEqual([r[0] for r in rows], self.urls)
        for kind in ("live","films","series"):
            positions,after = [],0
            while True:
                page = self.request(f"items?kind={kind}&after={after}&limit=37")
                positions.extend(r["pos"] for r in page["items"])
                after=page["next"]
                if after is None:break
            expected=[i for i,u in enumerate(self.urls,1) if ("/movie/" if kind=="films" else "/"+kind+"/") in u]
            self.assertEqual(positions,expected)

    def test_bad_guide_keeps_items(self):
        self.run_import(guide=b"<bad")
        status=self.request("status")
        self.assertEqual((status["status"],status["amount"]),("ready",len(self.urls)))
        self.assertIn("XMLTV",status["message"])

    def test_refresh_failure_preserves_previous_catalog(self):
        self.run_import()
        bad=("#EXTM3U\n" + "\n".join(self.urls[:80])+"\n#EXT-X-ENDLIST").encode()
        self.run_import(payload=bad,gen="two")
        status=self.request("status")
        self.assertEqual((status["status"],status["version"],status["available"]),("error","one",len(self.urls)))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM cat_item WHERE generation='two'").fetchone()[0],0)

    def test_cleanup_failure_rolls_back_publication(self):
        self.run_import()
        self.db.execute("""CREATE TRIGGER reject_old_cleanup BEFORE DELETE ON cat_item
            WHEN OLD.generation='one' BEGIN SELECT RAISE(ABORT,'fixture'); END""")
        observed=self.run_import(gen="two",inspect=lambda:self.request("status")["version"])
        self.assertEqual(observed,["one"])
        status=self.request("status")
        self.assertEqual((status["version"],status["status"]),("one","error"))
        self.assertTrue(self.request("items?limit=1")["items"])

    def test_short_first_batch_and_bounded_tail(self):
        self.assertEqual([len(b) for b in catalog._batch(range(2105),first_size=36)],[36,1000,1000,69])

    def test_cold_failure_hides_partial_items(self):
        bad=("#EXTM3U\n"+"\n".join(self.urls[:80])+"\n#EXT-X-ENDLIST").encode()
        self.run_import(payload=bad)
        self.assertEqual(self.request("status")["status"],"error")
        self.assertEqual(self.request("items")["items"],[])


    def test_truncated_http_download_is_reported(self):
        import http.client
        class LocalSocket:
            def makefile(self, *_):
                return io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nshort")
            def close(self):
                pass
        sock=LocalSocket()
        response=http.client.HTTPResponse(sock)
        response.begin()
        with catalog.PublicResponse(response,sock,"https://fixture.test") as raw:
            buf=bytearray(1024)
            self.assertEqual(raw.readinto(buf),5)
            with self.assertRaises(catalog.SourceError):
                raw.readinto(buf)

    def test_stale_worker_cannot_replace_new_generation(self):
        self.run_import()
        self.db.execute("UPDATE cat_state SET pending='new',status='loading',loaded=0")
        self.db.commit()
        source=io.BytesIO(("\n".join(self.urls[:40])).encode())
        source.url=self.pl["url"]
        self.assertTrue(catalog._workers.acquire(False))
        with patch.object(catalog,"open_public",return_value=source):
            catalog._import(self.path,1,"obsolete",self.pl["url"],"")
        state=self.db.execute("SELECT generation,pending,status FROM cat_state").fetchone()
        self.assertEqual(tuple(state),("one","new","loading"))

    def test_duplicate_url_selects_clicked_position(self):
        self.run_import()
        uid=hashlib.sha256(self.urls[100].encode()).hexdigest()
        self.assertEqual(self.request("play?id="+uid)["name"],"T1")
        self.assertEqual(self.request("play?id="+uid+"&pos=101")["name"],"T100")
        with self.assertRaises(ValueError):
            self.request("play?id="+uid+"&pos=2"+"0")

    def test_status_reclaims_empty_published_generation(self):
        self.run_import()
        with self.db:
            self.db.execute("DELETE FROM cat_item")
        with patch.object(catalog.threading.Thread,"start") as start:
            status=self.request("status")
            try:
                start.assert_called_once()
                self.assertEqual((status["status"],status["available"]),("loading",0))
                self.assertNotEqual(status["version"],"one")
            finally:
                if start.called: catalog._workers.release()

    def test_categories_and_items_follow_input_across_pages(self):
        rows = [('Z Notícias','Último'),('A Esporte','Primeiro'),('Z Notícias','Último'),('__favorites__','Literal')]
        playlist = '#EXTM3U\n'+''.join(f'#EXTINF:-1 group-title="{g}",{name}\nhttps://fixture.test/live/{name}\n' for g,name in rows)
        self.run_import(payload=playlist.encode())
        one=self.request('groups?kind=live&limit=2')
        two=self.request('groups?kind=live&limit=2&after='+str(one['next']))
        self.assertEqual(one['groups']+two['groups'],['Z Notícias','A Esporte','__favorites__'])
        self.assertEqual([(r['group_name'],r['name']) for r in self.request('items')['items']],rows)

    def test_unique_channel_title_links_provider_id_to_xml_id(self):
        source=b'#EXTM3U\n#EXTINF:-1 tvg-id="legacy",Canal A\nhttps://fixture.test/live/1\n'
        xml=b'<tv><channel id="xml-A"><display-name>Canal A</display-name></channel><programme channel="xml-A" start="20990101000000 +0000"><title>Jornal</title></programme></tv>'
        self.run_import(payload=source,guide=xml)
        self.assertEqual(tuple(self.db.execute("SELECT channel,title FROM cat_epg").fetchone()),('legacy','Jornal'))

    def test_header_relative_guides_and_xtream_credentials(self):
        from urllib.parse import urlsplit,parse_qs
        guides=[]
        list(catalog._rows(io.BytesIO(b'#EXTM3U x-tvg-url="a.xml,b.xml.gz" url-tvg="a.xml"\nhttps://fixture.test/live/1\n'),
                           'https://fixture.test/base/list',guides))
        self.assertEqual(guides,['https://fixture.test/base/a.xml','https://fixture.test/base/b.xml.gz'])
        addr=catalog._xtream_guide('https://fixture.test/base/get.php?type=m3u_plus&username=a%26b&password=p%2B')
        self.assertEqual(urlsplit(addr).path,'/base/xmltv.php')
        self.assertEqual(parse_qs(urlsplit(addr).query),{'username':['a&b'],'password':['p+']})
        self.assertEqual(catalog._xtream_guide('https://fixture.test/my-list'),'')

    def test_xmltv_gzip_matches_exact_unique_alias_and_ignores_unrelated(self):
        import gzip
        xml=b"""<tv><channel id="sport"><display-name>Canal B</display-name></channel>
          <channel id="x"><display-name>Comum</display-name></channel>
          <channel id="y"><display-name>Comum</display-name></channel>"""
        for key in ['direct','sport','x','y','outside']:
            xml+=f'<programme channel="{key}" start="20990101000000 +0000" stop="20990101010000 +0000"><title>{key}</title></programme>'.encode()
        playlist=b'#EXTM3U\n#EXTINF:-1 tvg-id=" direct ",A\nhttps://fixture.test/live/1\n#EXTINF:-1,Canal B\nhttps://fixture.test/live/2\n#EXTINF:-1,Comum\nhttps://fixture.test/live/3\n'
        self.run_import(payload=playlist,guide=gzip.compress(xml+b'</tv>'))
        self.assertEqual([tuple(r) for r in self.db.execute('SELECT channel,title FROM cat_epg ORDER BY channel')],
                         [('Canal B','sport'),('direct','direct')])
        items=self.request('items')['items']
        self.assertEqual(self.request('epg?id='+items[1]['id'])['programmes'][0]['title'],'sport')

    def test_xml_refresh_preserves_catalog_and_last_good_guide(self):
        m3u=b'#EXTM3U\n#EXTINF:-1 tvg-id="one",Canal\nhttps://fixture.test/live/1\n'
        xml=b'<tv><programme channel="one" start="20990101000000 +0000" stop="20990101010000 +0000"><title>Antigo</title></programme></tv>'
        self.run_import(payload=m3u,guide=xml)
        def renew(content):
            def origin(url):
                src=io.BytesIO(m3u if url==self.pl['url'] else content)
                src.url=url
                return src
            self.assertTrue(catalog._refresh_slot.acquire(False))
            with patch.object(catalog,'open_public',origin):
                catalog._renew_guide(self.path,1,'one',self.pl['url'],self.pl['epg'])
            return self.db.execute('SELECT title FROM cat_epg').fetchone()[0]
        self.assertEqual(renew(xml.replace(b'Antigo',b'Novo')),'Novo')
        self.assertEqual(renew(b'<bad'),'Novo')
        self.assertEqual(self.request('status')['amount'],1)

    def test_short_epg_fallback_cached(self):
        import time,json
        self.run_import()
        entry=self.db.execute("SELECT * FROM cat_item WHERE pos=1").fetchone()
        now=int(time.time())
        listing={'title':'QWdvcmE=','start_timestamp':now-20,'stop_timestamp':now+600}
        pl_url='https://fixture.test/get.php?username=a&password=p'
        with patch.object(catalog,'open_public',return_value=io.BytesIO(json.dumps({'epg_listings':[listing]}).encode())) as mock:
            for _ in range(2):
                catalog._short_epg(self.db,(1,'one'),pl_url,entry,now)
            self.assertEqual(mock.call_count,1)
            self.assertIn('action=get_short_epg&stream_id=0',mock.call_args.args[0])
        self.assertEqual(self.request('epg?id='+entry['uid'])['programmes'][0]['title'],'Agora')

    def test_several_xmltv_sources_deduplicate_and_ignore_broken_source(self):
        self.run_import()
        with self.db:
            self.db.execute("UPDATE cat_state SET pending='one'")
        def xml(title,day):
            return f'<programme channel="T0" start="209901{day}000000 +0000" stop="209901{day}010000 +0000"><title>{title}</title></programme>'
        feeds={'a':'<tv>'+xml('Primeiro','01')+'</tv>',
               'b':'<tv>'+xml('Duplicado','01')+xml('Segundo','02')+'</tv>',
               'c':'<tv>'+xml('Parcial','03')}
        def origin(key):
            src=io.BytesIO(feeds[key].encode())
            src.url=key
            return src
        with patch.object(catalog,'open_public',origin):
            message=catalog._load_guides(self.db,1,'one',len(self.urls),list(feeds))
        self.assertIn('Parte',message)
        self.assertEqual([r[0] for r in self.db.execute('SELECT title FROM cat_epg ORDER BY start')],['Primeiro','Segundo'])

    def test_relative_plain_media_and_extgrp_before_title(self):
        source=io.BytesIO(b'#EXTM3U\n#EXTGRP:Z\n#EXTINF:-1,Alpha\nalpha.ts\nbeta.ts\n')
        rows=list(catalog._rows(source,'https://fixture.test/base/list',[]))
        self.assertEqual([(r[2],r[-1]) for r in rows],[('Z','https://fixture.test/base/alpha.ts'),('Sem grupo','https://fixture.test/base/beta.ts')])

    def test_infers_missing_stop_from_same_station(self):
        xml=b'<tv><programme channel="T0" start="20990101000000 +0000"><title>A</title></programme><programme channel="T3" start="20990101000500 +0000"><title>X</title></programme><programme channel="T0" start="20990101003000 +0000"><title>B</title></programme></tv>'
        self.run_import(guide=xml)
        rows=self.db.execute("SELECT start,stop FROM cat_epg WHERE channel='T0' ORDER BY start").fetchall()
        self.assertEqual(rows[0]['stop'],rows[1]['start'])
        self.assertIsNone(rows[1]['stop'])

    def test_live_provider_path_preserves_movie_named_channel_group(self):
        self.assertEqual(catalog._kind('https://fixture.test/live/user/pass/15.ts','Filmes','Cinema',{}),'live')
        self.assertEqual(catalog._kind('https://fixture.test/15','Séries','Canal',{'type':'live'}),'live')

    def test_typed_mixed_group_exact_order_and_unknown(self):
        records=[
            ('type="movies"', 'Fim', 'a', 'films'),
            ('tvg-type="channel"', 'Cinema', 'b.mp4', 'live'),
            ('stream-type="Série"', 'Início', 'c', 'series'),
            ('', 'Show 1x02', 'd.mp4', 'series'),
            ('', 'Incerto', 'e.m3u8', 'unknown'),
            ('', 'Mesmo nome', 'movie/user/pass/42.m3u8', 'films'),
            ('', 'Mesmo nome', 'live/user/pass/42.m3u8', 'live'),
            ('type="vod"', 'Drama S01 E02', 'episode', 'series'),
            ('', 'Outro', 'get.php?stream_type=movie', 'films'),
        ]
        data='#EXTM3U\n'+''.join(f'#EXTINF:-1 group-title="Misto" {attrs},{name}\nhttps://fixture.test/{url}\n' for attrs,name,url,_ in records)
        self.run_import(payload=data.encode())
        self.assertEqual(len(self.request('items?kind=all')['items']),len(records))
        for kind in ('live','films','series'):
            rows=self.request('items?kind='+kind+'&group=Misto')['items']
            self.assertEqual([r['pos'] for r in rows],[i+1 for i,row in enumerate(records) if row[-1]==kind])
            self.assertEqual(self.request('groups?kind='+kind)['groups'],['Misto'])
        with self.assertRaises(ValueError):self.request('items?kind=typo')

    def test_reclassify_existing_cache_after_upgrade(self):
        self.run_import()
        with self.db:
            self.db.execute('UPDATE cat_state SET classifier=0')
            self.db.execute("UPDATE cat_item SET kind='live'")
        source=b'#EXTM3U\n#EXTINF:-1 type="filmes",Cinema\nhttps://fixture.test/42\n'
        def origin(url):
            stream=io.BytesIO(b'<tv/>' if url==self.pl['epg'] else source)
            stream.url=url
            return stream
        import threading
        original_start=threading.Thread.start
        started=[]
        def start(thread):
            started.append(thread); original_start(thread)
        with patch.object(catalog,'open_public',origin),patch.object(threading.Thread,'start',start):
            self.request('status')
            self.assertEqual(len(started),1);started[0].join(4)
            self.assertFalse(started[0].is_alive())
        self.assertEqual(self.request('items?kind=live')['items'],[])
        self.assertEqual(self.request('items?kind=films')['items'][0]['name'],'Cinema')

    def test_upgrade_failure_keeps_previous_items_in_explore(self):
        self.run_import()
        with self.db:self.db.execute("UPDATE cat_state SET classifier=-1,status='error'")
        self.assertTrue(self.request('items')['items'])
        self.assertFalse(self.request('items?kind=live')['items'])

    def test_xmltv_confirms_opaque_station_and_mixed_folder_is_ambiguous(self):
        m3u=b'#EXTM3U\n#EXTINF:-1 tvg-id="station-id" group-title="Geral",TV local\nhttps://fixture.test/7\n#EXTINF:-1 group-title="Filmes e Series",Titulo\nhttps://fixture.test/video.mp4\n'
        xml=b'<tv><programme channel="station-id" start="20990101000000 +0000"><title>Jornal</title></programme></tv>'
        self.run_import(payload=m3u,guide=xml)
        self.assertEqual([r['name'] for r in self.request('items?kind=live')['items']],['TV local'])
        self.assertEqual(self.request('groups?kind=live')['groups'],['Geral'])
        self.assertEqual([r['kind'] for r in self.request('items')['items']],['live','unknown'])
