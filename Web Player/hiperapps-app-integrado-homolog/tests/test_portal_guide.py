import unittest
from portal_sync import _optional_guide

class OptionalGuideTests(unittest.TestCase):
    def test_missing_invalid_or_cleared(self):
        for item in ({},{'epg_url':'http://['},{'epg':'file:///data'},{'epg':123}):
            self.assertIsNone(_optional_guide(item))
        self.assertEqual(_optional_guide({'epg':''}),'')
        self.assertEqual(_optional_guide({'epg':'https://fixture.test/g.xml'}),'https://fixture.test/g.xml')
