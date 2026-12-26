import http.client
import json
import socket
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

    def test_a_password_change_ends_the_saved_sessions(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            with mock.patch.multiple(server, STATE_DIR=state, SESSIONS_FILE=state / "sessions.json",
                                     PASSWORD_HASH="pbkdf2_sha256:310000:aa:bb"):
                with server.SESSIONS_LOCK:
                    server.SESSIONS.clear()
                    server.SESSIONS["a" * 64] = {"csrf": "live", "expires": time.time() + 60}
                    server.sessions_save()
                    server.SESSIONS.clear()
                with mock.patch.object(server, "PASSWORD_HASH", "pbkdf2_sha256:310000:cc:dd"):
                    server.sessions_load()
                with server.SESSIONS_LOCK:
                    self.assertEqual(server.SESSIONS, {})
                server.sessions_load()   # the same password: kept
                with server.SESSIONS_LOCK:
                    self.assertEqual(list(server.SESSIONS), ["a" * 64])
                    server.SESSIONS.clear()

    def test_old_and_damaged_session_files(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            path = state / "sessions.json"
            with mock.patch.multiple(server, STATE_DIR=state, SESSIONS_FILE=path):
                path.write_text(json.dumps({
                    "password": server.password_mark(),
                    "sessions": {
                        "a" * 64: {"csrf": "good", "expires": time.time() + 60},
                        "b" * 64: {"csrf": "x", "expires": [1]},
                        "c" * 64: "nonsense",
                        "d" * 64: {"csrf": "x", "expires": time.time() + 10 * server.SESSION_SECONDS},
                    },
                }), encoding="utf-8")
                server.sessions_load()
                with server.SESSIONS_LOCK:
                    self.assertEqual(list(server.SESSIONS), ["a" * 64])
                    server.SESSIONS.clear()
                before_0_16 = json.dumps({"a" * 64: {"csrf": "x", "expires": time.time() + 60}})
                for text in (before_0_16, "[]", '{"password": "x", "sessions": []}', "null"):
                    path.write_text(text, encoding="utf-8")
                    server.sessions_load()
                with server.SESSIONS_LOCK:
                    self.assertEqual(server.SESSIONS, {})


class LoginLimitTests(unittest.TestCase):
    def setUp(self):
        with server.LOGIN_LOCK:
            server.LOGIN_FAILURES.clear()

    tearDown = setUp

    def test_attempts_at_the_same_moment_count_before_the_password_check(self):
        results = []
        threads = [threading.Thread(target=lambda: results.append(server.login_attempt("192.0.2.1"))) for _ in range(30)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(results.count(0), server.LOGIN_ATTEMPTS)
        self.assertEqual(server.login_attempt("192.0.2.2"), 0)   # another address is not affected

    def test_old_attempts_expire(self):
        with server.LOGIN_LOCK:
            server.LOGIN_FAILURES["192.0.2.1"] = [time.time() - server.LOGIN_WINDOW - 1] * 20
        self.assertEqual(server.login_attempt("192.0.2.1"), 0)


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

    def test_running_instances_of_a_template_are_added(self):
        units = {}
        admin_helper.apply_unit_states(units, (
            "wg-quick@wg0.service loaded active exited WireGuard\n"
            "gone@x.service not-found inactive dead gone@x.service\n"
            "other.service loaded active running Not in the unit files\n"
        ))
        self.assertEqual(units, {"wg-quick@wg0.service": {
            "unit": "wg-quick@wg0.service", "active": "active", "sub": "exited", "description": "WireGuard"}})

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
        cls.httpd = server.Server(("127.0.0.1", 0), server.Handler)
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
            token = json.loads(response.read().decode())["csrf"]

        request = urllib.request.Request(
            self.base_url + "/api/reboot",
            data=b"{}",
            headers={"Content-Type": "application/json", "Cookie": cookie},
            method="POST",
        )
        # the cookie alone (a program on another port of this server can see it) opens nothing, not even reading
        for refused in (request, urllib.request.Request(self.base_url + "/api/selfupdate", headers={"Cookie": cookie})):
            with self.assertRaises(urllib.error.HTTPError) as forbidden:
                urllib.request.urlopen(refused)
            self.assertEqual(forbidden.exception.code, 401)
            forbidden.exception.close()
        request = urllib.request.Request(self.base_url + "/api/selfupdate", headers={"Cookie": cookie, "X-CSRF-Token": token})
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 200)

    def test_two_step_sign_in(self):
        def call(path, payload, headers=None):
            request = urllib.request.Request(self.base_url + path, data=json.dumps(payload).encode(),
                                             headers={"Content-Type": "application/json", **(headers or {})}, method="POST")
            try:
                with urllib.request.urlopen(request) as response:
                    cookie = (response.headers["Set-Cookie"] or "").split(";", 1)[0]
                    return response.status, json.loads(response.read()), cookie
            except urllib.error.HTTPError as error:
                with error:
                    return error.code, json.loads(error.read()), ""

        def code(shift):
            return server.totp_code(secret, int(time.time()) // 30 + shift)
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(server, "TOTP_FILE", server.Path(folder, "totp.json")), \
                mock.patch.object(server, "TOTP_USED", [0]), mock.patch.object(server, "login_attempt", return_value=0):
            _, answer, cookie = call("/api/login", {"password": self.password})
            mine = {"Cookie": cookie, "X-CSRF-Token": answer["csrf"]}
            _, answer, cookie = call("/api/login", {"password": self.password})
            other = {"Cookie": cookie, "X-CSRF-Token": answer["csrf"]}
            self.assertEqual(call("/api/two-factor", {"action": "start"})[0], 401)
            secret = call("/api/two-factor", {"action": "start"}, mine)[1]["secret"]
            self.assertEqual(call("/api/two-factor", {"action": "enable", "code": code(0)}, other)[1]["code"], "wrong_code")
            self.assertIsNone(server.totp_secret(), "off until a right code")
            self.assertEqual(call("/api/two-factor", {"action": "enable", "code": code(-1)}, mine)[0], 200)
            self.assertEqual(call("/api/two-factor", {"action": "start"}, other)[0], 401, "the other session has ended")
            self.assertEqual(call("/api/two-factor", {"action": "start"}, mine)[0], 400, "the key is not shown or replaced")
            self.assertEqual(call("/api/login", {"password": self.password})[1]["code"], "code_required")
            self.assertEqual(call("/api/login", {"password": "wrong", "code": code(0)})[1]["code"], "wrong_password")
            self.assertEqual(call("/api/login", {"password": self.password, "code": "abc"})[1]["code"], "wrong_code")
            self.assertEqual(call("/api/login", {"password": self.password, "code": code(0)})[0], 200)
            self.assertEqual(call("/api/two-factor", {"action": "disable", "code": code(1)}, mine)[0], 200)
            self.assertEqual(call("/api/login", {"password": self.password})[0], 200)

    def test_a_half_sent_request_does_not_hold_the_server(self):
        self.assertTrue(0 < server.Handler.timeout <= 60)

    def test_one_address_cannot_open_any_number_of_connections(self):
        address = self.httpd.server_address
        with mock.patch.object(server, "MAX_CONNECTIONS", 3), mock.patch.object(server, "is_loopback", return_value=False):
            half_sent = [socket.create_connection(address, timeout=5) for _ in range(3)]
            for connection in half_sent:
                connection.sendall(b"GET / HTTP/1.1\r\n")
            with self.assertRaises((OSError, http.client.HTTPException)):
                urllib.request.urlopen(self.base_url + "/", timeout=5).close()
            for connection in half_sent:
                connection.close()
            for _ in range(100):   # the closed ones free their places
                if not self.httpd.open_connections:
                    break
                time.sleep(0.05)
            with urllib.request.urlopen(self.base_url + "/", timeout=5) as response:
                self.assertEqual(response.status, 200)

    def test_wrong_passwords_are_limited_and_the_right_one_clears_the_count(self):
        with server.LOGIN_LOCK:
            server.LOGIN_FAILURES.clear()

        def login(password):
            request = urllib.request.Request(
                self.base_url + "/api/login", data=json.dumps({"password": password}).encode(),
                headers={"Content-Type": "application/json"}, method="POST",
            )
            try:
                with urllib.request.urlopen(request) as response:
                    return response.status
            except urllib.error.HTTPError as error:
                error.close()
                return error.code

        with mock.patch.object(server.time, "sleep"):
            self.assertEqual(login(self.password), 200)
            self.assertEqual([login("wrong") for _ in range(server.LOGIN_ATTEMPTS)], [403] * server.LOGIN_ATTEMPTS)
            self.assertEqual(login(self.password), 429)
        with server.LOGIN_LOCK:
            server.LOGIN_FAILURES.clear()


if __name__ == "__main__":
    unittest.main()
