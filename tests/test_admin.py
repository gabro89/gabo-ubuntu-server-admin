import http.server
import json
import threading
import unittest
import urllib.error
import urllib.request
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
        with server.SESSIONS_LOCK:
            server.SESSIONS.clear()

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
