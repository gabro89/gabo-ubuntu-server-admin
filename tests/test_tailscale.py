import os
import tempfile
import unittest
from unittest import mock

import admin_helper
import server

OURS = {"TCP": {"443": {"HTTPS": True}},
        "Web": {"homeserver.tail1234.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:28100"}}}}}
OTHER = {"TCP": {"443": {"HTTPS": True}},
         "Web": {"homeserver.tail1234.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8080"}}}}}
ONLY_8443 = {"TCP": {"8443": {"HTTPS": True}},
             "Web": {"homeserver.tail1234.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8080"}}}}}
RUNNING = {"state": "Running", "dnsName": "homeserver.tail1234.ts.net", "certDomains": True}


class ServeStatusTest(unittest.TestCase):
    def test_who_has_port_443(self):
        self.assertEqual(admin_helper.serve_https({}, 28100), "off")
        self.assertEqual(admin_helper.serve_https(OURS, 28100), "on")
        self.assertEqual(admin_helper.serve_https(OTHER, 28100), "other")
        self.assertEqual(admin_helper.serve_https(ONLY_8443, 28100), "off")
        self.assertEqual(admin_helper.serve_https({"TCP": {"443": {"TCPForward": "127.0.0.1:22"}}}, 28100), "other")
        localhost = {"Web": {"x:443": {"Handlers": {"/": {"Proxy": "http://localhost:28100/"}}}}}
        self.assertEqual(admin_helper.serve_https(localhost, 28100), "on")
        self.assertEqual(admin_helper.serve_target(OTHER), "http://127.0.0.1:8080")

    def test_panel_port_from_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "env")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("GSA_LANG=hu\nGSA_PORT=28555\n")
            with mock.patch.object(admin_helper, "PANEL_ENV", path):
                self.assertEqual(admin_helper.panel_port(), 28555)
            with mock.patch.object(admin_helper, "PANEL_ENV", os.path.join(folder, "missing")):
                self.assertEqual(admin_helper.panel_port(), 28100)


class TailscaleHttpsTest(unittest.TestCase):
    def setUp(self):
        patches = [mock.patch.object(admin_helper, "panel_port", return_value=28100),
                   mock.patch.object(admin_helper, "run")]
        self.run = [patch.start() for patch in patches][1]
        for patch in patches:
            self.addCleanup(patch.stop)

    def state(self, **changes):
        return mock.patch.object(admin_helper, "tailscale_state", return_value={**RUNNING, **changes})

    def serve(self, *answers):
        return mock.patch.object(admin_helper, "serve_status", side_effect=list(answers))

    def test_not_signed_in(self):
        with self.state(state="NeedsLogin"):
            self.assertEqual(admin_helper.tailscale_https("enable"), {"ok": False, "problem": "not-connected"})

    def test_certificates_not_allowed(self):
        with self.state(certDomains=False), self.serve({}):
            answer = admin_helper.tailscale_https("enable")
        self.assertEqual(answer["problem"], "https-off")
        self.assertTrue(answer["adminUrl"].startswith("https://login.tailscale.com/"))

    def test_port_443_taken_is_left_alone(self):
        with self.state(), self.serve(OTHER, OTHER), mock.patch.object(admin_helper.subprocess, "run") as call:
            answer = admin_helper.tailscale_https("enable")
        self.assertEqual(answer, {"ok": False, "problem": "busy", "detail": "http://127.0.0.1:8080"})
        call.assert_not_called()

    def test_enable(self):
        done = mock.Mock(stdout="Available within your tailnet", stderr="", returncode=0)
        with self.state(), self.serve({}, OURS), mock.patch.object(admin_helper.subprocess, "run", return_value=done) as call:
            answer = admin_helper.tailscale_https("enable")
        self.assertEqual(answer, {"ok": True, "url": "https://homeserver.tail1234.ts.net"})
        self.assertEqual(call.call_args[0][0],
                         ["/usr/bin/tailscale", "serve", "--bg", "--https=443", "http://127.0.0.1:28100"])

    def test_consent_link(self):
        waiting = admin_helper.subprocess.TimeoutExpired(
            "tailscale", 60, output=b"To enable, visit:\n\n  https://login.tailscale.com/f/serve?node=abc\n")
        with self.state(), self.serve({}, {}), mock.patch.object(admin_helper.subprocess, "run", side_effect=waiting):
            answer = admin_helper.tailscale_https("enable")
        self.assertEqual(answer, {"ok": False, "problem": "consent",
                                  "consentUrl": "https://login.tailscale.com/f/serve?node=abc"})

    def test_disable_only_ours(self):
        with self.state(), self.serve(OTHER):
            self.assertEqual(admin_helper.tailscale_https("disable"), {"ok": True})
        self.run.assert_not_called()
        with self.state(), self.serve(OURS):
            admin_helper.tailscale_https("disable")
        self.run.assert_called_once_with(["/usr/bin/tailscale", "serve", "--https=443", "off"], timeout=60)


class ClientIpTest(unittest.TestCase):
    def test_forwarded_only_from_this_server(self):
        self.assertEqual(server.client_ip("127.0.0.1", "203.0.113.9, 100.64.0.7"), "100.64.0.7")
        self.assertEqual(server.client_ip("127.0.0.1", ""), "127.0.0.1")
        self.assertEqual(server.client_ip("127.0.0.1", "nonsense"), "127.0.0.1")
        self.assertEqual(server.client_ip("192.168.1.30", "100.64.0.7"), "192.168.1.30")


if __name__ == "__main__":
    unittest.main()
