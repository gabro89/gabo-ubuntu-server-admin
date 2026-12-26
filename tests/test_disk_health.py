import json
import unittest
from unittest import mock

import admin_helper


def ata(passed, **sectors):
    ids = {"reallocated": 5, "pending": 197, "crc": 199}
    return json.dumps({"smart_status": {"passed": passed}, "temperature": {"current": 35}, "power_on_time": {"hours": 100},
                       "ata_smart_attributes": {"table": [{"id": ids[key], "raw": {"value": value}} for key, value in sectors.items()]}})


def nvme(**log):
    return json.dumps({"smart_status": {"passed": True}, "nvme_smart_health_information_log": log})


class DiskHealthTests(unittest.TestCase):
    def health(self, text):
        return admin_helper.parse_smart(text)["health"]

    def test_states(self):
        self.assertEqual(admin_helper.parse_smart(ata(True, reallocated=0, crc=9)),   # 199: a bad cable, not the disk
                         {"health": "good", "errors": 0, "worn": None, "temperature": 35, "hours": 100})
        self.assertEqual(self.health(ata(True, reallocated=8, pending=1)), "warning")
        self.assertEqual(self.health(ata(False)), "failing")
        self.assertEqual(self.health(nvme(critical_warning=0, percentage_used=12, media_errors=0)), "good")
        self.assertEqual(self.health(nvme(critical_warning=0, percentage_used=95, media_errors=0)), "warning")
        self.assertEqual(self.health(nvme(critical_warning=4)), "failing")
        asleep = {"smartctl": {"messages": [{"string": "Device is in STANDBY mode, exit(2)", "severity": "information"}]}}
        self.assertEqual(self.health(json.dumps(asleep)), "asleep")

    def test_no_answer_is_never_healthy(self):
        for text in ("", "[]", "{}", '{"smartctl": {"messages": [{"string": "Unknown USB bridge"}]}}'):
            self.assertEqual(self.health(text), "unknown")

    def test_only_real_disks_and_usb_cases_asked_twice(self):
        listing = {"blockdevices": [{"name": "loop0", "type": "loop", "size": 5}, {"name": "zram0", "type": "disk", "size": 5},
                                    {"name": "sr0", "type": "rom", "size": 5}, {"name": "sdb", "type": "disk", "size": 9, "model": "Disk "}]}
        answers = [mock.Mock(stdout="{}"), mock.Mock(stdout=ata(True))]
        with mock.patch.object(admin_helper.os, "access", return_value=True), \
                mock.patch.object(admin_helper, "run", return_value=mock.Mock(stdout=json.dumps(listing))), \
                mock.patch.object(admin_helper.subprocess, "run", side_effect=answers):
            disks = admin_helper.disk_health()["disks"]
        self.assertEqual([(disk["name"], disk["model"], disk["health"]) for disk in disks], [("sdb", "Disk", "good")])


if __name__ == "__main__":
    unittest.main()
