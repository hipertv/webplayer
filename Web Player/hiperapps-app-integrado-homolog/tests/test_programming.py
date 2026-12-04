import os
import sqlite3
import time
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

import programming


class ProgrammingTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("""
            CREATE TABLE devices(id INTEGER PRIMARY KEY, active_list INTEGER, expires TEXT);
            CREATE TABLE playlists(id INTEGER PRIMARY KEY, device_id INTEGER, expires TEXT, url TEXT, epg TEXT);
            CREATE TABLE cat_state(playlist INTEGER, generation TEXT, status TEXT);
            CREATE TABLE cat_item(
                playlist INTEGER, generation TEXT, uid TEXT, name TEXT, kind TEXT,
                channel TEXT, url TEXT
            );
            CREATE TABLE cat_epg(
                playlist INTEGER, generation TEXT, channel TEXT, start INTEGER,
                stop INTEGER, title TEXT, description TEXT
            );
        """)
        self.db.execute("INSERT INTO devices VALUES(1,10,NULL)")
        self.db.execute("INSERT INTO playlists VALUES(10,1,NULL,'https://stream.example.test/list.m3u','')")
        self.db.execute("INSERT INTO cat_state VALUES(10,'generation-1','ready')")
        self.db.execute("INSERT INTO cat_item VALUES(10,'generation-1','item-1','Canal Teste','live','channel-1','https://stream.example.test/live.m3u8')")
        self.start = int(time.time()) + 3600
        self.stop = self.start + 1800
        self.db.execute(
            "INSERT INTO cat_epg VALUES(10,'generation-1','channel-1',?,?,?,?)",
            (self.start, self.stop, "Programa de Teste", "Sinopse de teste"),
        )
        programming.ensure_schema(self.db)
        self.device = self.db.execute("SELECT * FROM devices WHERE id=1").fetchone()

    def tearDown(self):
        self.db.close()

    def test_create_and_list_server_side_reminder(self):
        created = programming.route(self.db, self.device, "POST", "/api/schedules", {
            "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "reminder"
        })
        self.assertTrue(created["ok"])
        self.assertEqual(created["item"]["title"], "Programa de Teste")
        self.assertEqual(created["item"]["mode"], "reminder")

        listed = programming.route(self.db, self.device, "GET", "/api/schedules", {})
        self.assertEqual(len(listed["items"]), 1)
        self.assertFalse(listed["recording_available"])

    def test_due_poll_only_returns_current_reminders(self):
        created = programming.route(self.db,self.device,"POST","/api/schedules",
            {"item_id":"item-1","start":self.start,"stop":self.stop,"mode":"reminder"})
        def due():
            return programming.route(self.db,self.device,"GET","/api/schedules/due",{})["items"]
        self.assertFalse(due())
        self.db.execute("UPDATE schedules SET start_ts=?",(int(time.time())-10,))
        self.assertEqual([row["id"] for row in due()],[created["item"]["id"]])
        self.db.execute("UPDATE schedules SET status='cancelled'")
        self.assertFalse(due())

    def test_duplicate_schedule_is_idempotent(self):
        payload = {"item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "reminder"}
        first = programming.route(self.db, self.device, "POST", "/api/schedules", payload)
        second = programming.route(self.db, self.device, "POST", "/api/schedules", payload)
        self.assertEqual(first["item"]["id"], second["item"]["id"])

    def test_cancel_schedule(self):
        created = programming.route(self.db, self.device, "POST", "/api/schedules", {
            "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "reminder"
        })
        result = programming.route(self.db, self.device, "POST", "/api/schedules/cancel", {
            "id": created["item"]["id"]
        })
        self.assertTrue(result["ok"])
        row = self.db.execute("SELECT status FROM schedules WHERE id=?", (created["item"]["id"],)).fetchone()
        self.assertEqual(row["status"], "cancelled")

    def test_cancelled_schedule_can_be_created_again(self):
        payload = {"item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "reminder"}
        first = programming.route(self.db, self.device, "POST", "/api/schedules", payload)
        programming.route(self.db, self.device, "POST", "/api/schedules/cancel", {"id": first["item"]["id"]})
        second = programming.route(self.db, self.device, "POST", "/api/schedules", payload)
        self.assertEqual(second["item"]["id"], first["item"]["id"])
        self.assertEqual(second["item"]["status"], "scheduled")

    def test_rejects_program_not_in_current_epg(self):
        with self.assertRaises(programming.ScheduleError) as caught:
            programming.route(self.db, self.device, "POST", "/api/schedules", {
                "item_id": "item-1", "start": self.start + 10, "stop": self.stop, "mode": "reminder"
            })
        self.assertEqual(caught.exception.status, 409)

    def test_recording_is_disabled_by_default(self):
        with patch.dict(os.environ, {"HIPER_RECORDING_ENABLED": "0", "HIPER_RECORDING_ALLOWED_HOSTS": ""}):
            with self.assertRaises(programming.ScheduleError) as caught:
                programming.route(self.db, self.device, "POST", "/api/schedules", {
                    "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "record"
                })
        self.assertEqual(caught.exception.status, 409)

    def test_recording_schedule_requires_allowlisted_host(self):
        with patch.object(programming, "_recording_config", return_value=(True, "ok", "/usr/bin/ffmpeg", {"stream.example.test"})), \
             patch.object(programming.catalog, "safe_url", return_value="https://stream.example.test/live.m3u8"):
            created = programming.route(self.db, self.device, "POST", "/api/schedules", {
                "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "record"
            })
        self.assertEqual(created["item"]["mode"], "record")
        self.assertEqual(created["item"]["status"], "scheduled")

    def test_recording_schedule_rejects_unapproved_host(self):
        with patch.object(programming, "_recording_config", return_value=(True, "ok", "/usr/bin/ffmpeg", {"other.example.test"})), \
             patch.object(programming.catalog, "safe_url", return_value="https://stream.example.test/live.m3u8"):
            with self.assertRaises(programming.ScheduleError) as caught:
                programming.route(self.db, self.device, "POST", "/api/schedules", {
                    "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "record"
                })
        self.assertEqual(caught.exception.status, 403)

    def test_completed_recording_can_be_deleted_by_owner(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {"HIPER_RECORDINGS_DIR": folder}):
            file_path = Path(folder) / "sample.mp4"
            file_path.write_bytes(b"test recording")
            self.db.execute(
                """INSERT INTO schedules
                   (id,device_id,playlist_id,item_uid,channel,title,description,start_ts,stop_ts,mode,status,created_ts,updated_ts,recording_file)
                   VALUES('record-1',1,10,'item-1','Canal Teste','Programa de Teste','',?,?, 'record','completed',?,?, 'sample.mp4')""",
                (self.start, self.stop, int(time.time()), int(time.time())),
            )
            result = programming.route(self.db, self.device, "POST", "/api/recordings/delete", {"id": "record-1"})
            self.assertTrue(result["ok"])
            self.assertFalse(file_path.exists())
            row = self.db.execute("SELECT status,recording_file FROM schedules WHERE id='record-1'").fetchone()
            self.assertEqual(row["status"], "deleted")
            self.assertIsNone(row["recording_file"])

    def test_rejects_non_live_items(self):
        self.db.execute("UPDATE cat_item SET kind='films' WHERE uid='item-1'")
        with self.assertRaises(programming.ScheduleError) as caught:
            programming.route(self.db, self.device, "POST", "/api/schedules", {
                "item_id": "item-1", "start": self.start, "stop": self.stop, "mode": "reminder"
            })
        self.assertEqual(caught.exception.status, 400)


if __name__ == "__main__":
    unittest.main()
