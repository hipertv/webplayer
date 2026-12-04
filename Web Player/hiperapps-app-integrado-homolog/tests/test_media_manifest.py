import unittest
from unittest.mock import patch
from urllib.parse import urlsplit,parse_qs

import server


class ManifestTest(unittest.TestCase):
    def test_rewrite_checks_once_per_manifest_origin_and_preserves_segment_order(self):
        text='#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\none.ts\ntwo.ts\nhttp://other.test/three.ts\n'
        with patch.object(server,'_safe_media_url') as validate:
            out=server._rewrite_hls(text,'http://fixture.test/live/list.m3u8')
            self.assertEqual(validate.call_count,2)
        segments=[line for line in out.splitlines() if not line.startswith('#')]
        urls=[server._media_from_ticket(parse_qs(urlsplit(line).query)['ticket'][0]) for line in segments]
        self.assertEqual(urls,['http://fixture.test/live/one.ts','http://fixture.test/live/two.ts','http://other.test/three.ts'])
