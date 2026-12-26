import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import admin_helper
import server

SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"   # the key of the RFC 6238 examples

SSH_LOG = """1766700000.123 home sshd[1]: Invalid user admin from 203.0.113.7 port 4000
1766700001.123 home sshd[1]: Failed password for invalid user admin from 203.0.113.7 port 4000 ssh2
1766700005.500 home sshd-session[2]: Failed password for root from 203.0.113.7 port 4001 ssh2
1766700009.000 home sshd[3]: Failed publickey for alex from 2001:db8::1 port 5000 ssh2
1766700010.000 home sshd[3]: Accepted publickey for alex from 192.168.1.5 port 5001 ssh2
"""


class TwoFactorTests(unittest.TestCase):
    def test_rfc_6238_codes(self):
        self.assertEqual(server.totp_code(SECRET, 59 // 30), "287082")
        self.assertEqual(server.totp_code(SECRET, 1111111109 // 30), "081804")

    def test_a_code_works_once_and_only_around_its_time(self):
        with mock.patch.object(server.time, "time", return_value=1111111109), mock.patch.object(server, "TOTP_USED", [0]):
            self.assertFalse(server.totp_ok(SECRET, server.totp_code(SECRET, 1111111109 // 30 - 2)))
            self.assertTrue(server.totp_ok(SECRET, "081804"))
            self.assertFalse(server.totp_ok(SECRET, "081804"))
            for bad in ("", "81804", "08180４", "0818041"):
                self.assertFalse(server.totp_ok(SECRET, bad))

    def test_a_damaged_file_does_not_switch_it_off(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(server, "TOTP_FILE", Path(folder, "totp.json")):
            self.assertIsNone(server.totp_secret())
            server.TOTP_FILE.write_text("{", encoding="utf-8")
            self.assertEqual(server.totp_secret(), "")
            self.assertFalse(server.totp_ok(server.totp_secret(), "000000"))
            server.TOTP_FILE.write_text(json.dumps({"secret": SECRET}), encoding="utf-8")
            self.assertEqual(server.totp_secret(), SECRET)


class SecurityOverviewTests(unittest.TestCase):
    def test_failed_ssh_sign_ins(self):
        total, addresses = admin_helper.parse_ssh_failures(SSH_LOG)
        self.assertEqual(total, 3)
        self.assertEqual(addresses[0], {"address": "203.0.113.7", "count": 2, "last": 1766700005})
        self.assertEqual(addresses[1]["address"], "2001:db8::1")


if __name__ == "__main__":
    unittest.main()
