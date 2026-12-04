import time
import unittest

import admin_helper
import server

SHOW_OUTPUT = """Id=apt-daily.timer
Description=Daily apt download activities
ActiveState=active
UnitFileState=enabled
NextElapseUSecRealtime=@1796400000
LastTriggerUSec=@1796356800
Unit=apt-daily.service
TimersCalendar={ OnCalendar=*-*-* 06,18:00:00 ; next_elapse=@1796400000 }
TimersMonotonic=

Id=systemd-tmpfiles-clean.timer
Description=Daily Cleanup of Temporary Directories
ActiveState=active
UnitFileState=static
NextElapseUSecRealtime=
LastTriggerUSec=n/a
Unit=systemd-tmpfiles-clean.service
TimersCalendar=
TimersMonotonic={ OnBootUSec=15min ; next_elapse=15min }
TimersMonotonic={ OnUnitActiveUSec=1d ; next_elapse=1d 15min }
"""


class TimerParsingTests(unittest.TestCase):
    def test_show_blocks_and_repeated_keys(self):
        blocks = admin_helper.parse_show(SHOW_OUTPUT)
        self.assertEqual([block["Id"] for block in blocks], ["apt-daily.timer", "systemd-tmpfiles-clean.timer"])
        self.assertEqual(blocks[1]["TimersMonotonic"].count("\n"), 1)

    def test_timestamps(self):
        self.assertEqual(admin_helper.show_timestamp("@1796400000"), 1796400000)
        self.assertIsNone(admin_helper.show_timestamp("n/a"))
        self.assertIsNone(admin_helper.show_timestamp(""))
        self.assertIsNone(admin_helper.show_timestamp("@0"))
        expected = int(time.mktime(time.strptime("2026-12-04 06:00:00", "%Y-%m-%d %H:%M:%S")))
        self.assertEqual(admin_helper.show_timestamp("Fri 2026-12-04 06:00:00 CET"), expected)

    def test_schedules(self):
        blocks = admin_helper.parse_show(SHOW_OUTPUT)
        self.assertEqual(admin_helper.timer_schedule(blocks[0]["TimersCalendar"], blocks[0]["TimersMonotonic"]),
                         ["*-*-* 06,18:00:00"])
        # newer systemd names them On…USec in `show`; both spellings end in "Sec"
        self.assertEqual(admin_helper.timer_schedule("", "{ OnBootSec=15min ; next_elapse=15min }"), ["OnBootSec=15min"])

    def test_timer_names_are_checked(self):
        for name in ("apt-daily.timer", "certbot.timer", "foo@bar.timer"):
            self.assertTrue(admin_helper.TIMER_RE.fullmatch(name), name)
            self.assertTrue(server.TIMER_RE.fullmatch(name), name)
        for bad in ("", "x.service", "-x.timer", "a b.timer", "../x.timer"):
            self.assertIsNone(admin_helper.TIMER_RE.fullmatch(bad), bad)
        with self.assertRaises(ValueError):
            admin_helper.checked_timer("gabo-server-admin-autoupdate.timer")


if __name__ == "__main__":
    unittest.main()
