import http.server
import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

import admin_helper
import server


class PasswordTests(unittest.TestCase):
    def test_password_hash_verifies_only_matching_password(self):
        stored = server.password_hash("correct horse battery staple", b"a" * 16, 100_000)
        with mock.patch.object(server, "PASSWORD_HASH", stored):
            self.assertTrue(server.verify_password("correct horse battery staple"))
            self.assertFalse(server.verify_password("incorrect"))

    def test_rejects_unreasonable_iteration_count(self):
        with mock.patch.object(server, "PASSWORD_HASH", "pbkdf2_sha256:1:abcd:abcd"):
            self.assertFalse(server.verify_password("password"))


    def test_hash_password_command_output_verifies(self):
        result = subprocess.run(
            [sys.executable, str(Path(server.__file__)), "--hash-password"],
            input="correct horse battery staple\n", capture_output=True, text=True, check=True,
        )
        stored = result.stdout.strip()
        self.assertRegex(stored, r"^pbkdf2_sha256:310000:[0-9a-f]{32}:[0-9a-f]{64}$")
        with mock.patch.object(server, "PASSWORD_HASH", stored):
            self.assertTrue(server.verify_password("correct horse battery staple"))


class SessionStoreTests(unittest.TestCase):
    def test_sessions_survive_a_restart_without_expired_ones(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            with mock.patch.multiple(server, STATE_DIR=state, SESSIONS_FILE=state / "sessions.json"):
                with server.SESSIONS_LOCK:
                    server.SESSIONS.clear()
                    server.SESSIONS["a" * 64] = {"csrf": "live", "expires": time.time() + 60}
                    server.SESSIONS["b" * 64] = {"csrf": "old", "expires": time.time() - 1}
                    server.sessions_save()
                    server.SESSIONS.clear()
                server.sessions_load()
                with server.SESSIONS_LOCK:
                    self.assertEqual(list(server.SESSIONS), ["a" * 64])
                    server.SESSIONS.clear()


class UpdateCheckTests(unittest.TestCase):
    def setUp(self):
        server.UPDATE.update(at=0.0, latest=None)

    def test_newer_version_is_compared_numerically(self):
        with mock.patch.multiple(server, VERSION="0.9.0", UPDATE_CHECK=True),                 mock.patch.object(server, "fetch_latest", return_value="0.10.0"):
            result = server.check_update()
        self.assertTrue(result["newer"])
        self.assertEqual(result["latest"], "0.10.0")

    def test_disabled_check_does_not_reach_github(self):
        with mock.patch.object(server, "UPDATE_CHECK", False),                 mock.patch.object(server, "fetch_latest") as fetch:
            self.assertEqual(server.check_update(True)["enabled"], False)
        fetch.assert_not_called()


class ServiceValidationTests(unittest.TestCase):
    def test_only_known_service_units_are_accepted(self):
        with mock.patch.object(admin_helper, "service_inventory", return_value=[
            {"unit": "ssh.service"},
        ]):
            self.assertEqual(admin_helper.checked_service("ssh.service"), "ssh.service")
            with self.assertRaises(ValueError):
                admin_helper.checked_service("unknown.service")
            with self.assertRaises(ValueError):
                admin_helper.checked_service("ssh.service;id")

    def test_failed_units_are_read_with_or_without_the_bullet(self):
        units = {"a.service": {}, "b.service": {}}
        admin_helper.apply_unit_states(units, (
            "a.service loaded failed failed Broken thing\n"
            "● b.service loaded active running Working thing\n"
        ))
        self.assertEqual(units["a.service"]["active"], "failed")
        self.assertEqual(units["a.service"]["description"], "Broken thing")
        self.assertEqual(units["b.service"]["active"], "active")
        self.assertEqual(units["b.service"]["sub"], "running")

    def test_logs_are_allowed_for_the_own_service_but_changes_are_not(self):
        with mock.patch.object(admin_helper, "service_inventory", return_value=[
            {"unit": admin_helper.APP_UNIT},
        ]):
            self.assertEqual(admin_helper.known_service(admin_helper.APP_UNIT), admin_helper.APP_UNIT)
            with self.assertRaises(ValueError):
                admin_helper.checked_service(admin_helper.APP_UNIT)
            with self.assertRaises(ValueError):
                admin_helper.known_service("../etc/passwd.service")

    def test_admin_service_cannot_be_modified(self):
        with mock.patch.object(admin_helper, "service_inventory", return_value=[
            {"unit": admin_helper.APP_UNIT},
        ]):
            with self.assertRaises(ValueError):
                admin_helper.checked_service(admin_helper.APP_UNIT)


class AuthenticationApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password = "a secure test password"
        cls.hash_patch = mock.patch.object(
            server, "PASSWORD_HASH",
            server.password_hash(cls.password, b"b" * 16, 100_000),
        )
        cls.hash_patch.start()
        cls.state_dir = tempfile.TemporaryDirectory()
        cls.state_patch = mock.patch.multiple(
            server, STATE_DIR=Path(cls.state_dir.name), SESSIONS_FILE=Path(cls.state_dir.name) / "sessions.json",
        )
        cls.state_patch.start()
        with server.SESSIONS_LOCK:
            server.SESSIONS.clear()
        cls.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = "http://127.0.0.1:{}".format(cls.httpd.server_port)

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2)
        cls.hash_patch.stop()
        cls.state_patch.stop()
        cls.state_dir.cleanup()
        with server.SESSIONS_LOCK:
            server.SESSIONS.clear()

    def test_unauthenticated_status_reports_code_and_language(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(self.base_url + "/api/status")
        body = json.loads(error.exception.read().decode())
        error.exception.close()
        self.assertEqual(error.exception.code, 401)
        self.assertEqual(body["code"], "auth_required")
        self.assertIn(body["lang"], ("en", "hu"))

    def test_admin_action_requires_session_and_csrf_token(self):
        request = urllib.request.Request(
            self.base_url + "/api/reboot",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as unauthenticated:
            urllib.request.urlopen(request)
        self.assertEqual(unauthenticated.exception.code, 401)
        unauthenticated.exception.close()

        payload = json.dumps({"password": self.password}).encode()
        request = urllib.request.Request(
            self.base_url + "/api/login",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request) as response:
            cookie = response.headers["Set-Cookie"].split(";", 1)[0]

        request = urllib.request.Request(
            self.base_url + "/api/reboot",
            data=b"{}",
            headers={"Content-Type": "application/json", "Cookie": cookie},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as forbidden:
            urllib.request.urlopen(request)
        self.assertEqual(forbidden.exception.code, 403)
        forbidden.exception.close()


if __name__ == "__main__":
    unittest.main()
