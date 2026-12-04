import unittest

import server

LAN = "192.168.1.20"


def allowed(header, peer=LAN, machine="homeserver", extra=frozenset()):
    return server.host_allowed(header, peer, machine, extra)


class HostNameTest(unittest.TestCase):
    def test_port_case_and_brackets(self):
        self.assertEqual(server.host_name("HomeServer:28100"), "homeserver")
        self.assertEqual(server.host_name("[fe80::1]:28100"), "fe80::1")
        self.assertEqual(server.host_name("[::1]"), "::1")
        self.assertEqual(server.host_name("homeserver.local."), "homeserver.local")
        self.assertEqual(server.host_name("192.168.1.20:28100"), "192.168.1.20")


class HostAllowedTest(unittest.TestCase):
    def test_addresses_and_own_names(self):
        for header in ("192.168.1.20:28100", "100.101.102.103:28100", "[fd7a:115c::1]:28100", "localhost:28100",
                       "homeserver:28100", "HomeServer.local:28100", "homeserver.lan", "homeserver.home.arpa",
                       "homeserver.fritz.box",
                       "homeserver.tail1234.ts.net:28100"):
            self.assertTrue(allowed(header), header)

    def test_machine_name_with_domain(self):
        self.assertTrue(allowed("homeserver.example.org", machine="homeserver.example.org"))
        self.assertTrue(allowed("homeserver.local", machine="homeserver.example.org"))

    def test_foreign_names_are_refused(self):
        for header in ("evil.example.com", "homeserver.evil.example.com", "evil.tail1234.ts.net",
                       "homeserver.a.b.ts.net", "localhost.evil.example", "otherserver.local:28100"):
            self.assertFalse(allowed(header), header)

    def test_allowed_hosts_setting(self):
        self.assertTrue(allowed("admin.example.com", extra=frozenset({"admin.example.com"})))
        self.assertFalse(allowed("other.example.com", extra=frozenset({"admin.example.com"})))
        self.assertTrue(allowed("anything.example", extra=frozenset({"*"})))

    def test_proxy_on_this_server_and_missing_header(self):
        self.assertTrue(allowed("admin.example.com", peer="127.0.0.1"))
        self.assertTrue(allowed("admin.example.com", peer="::1"))
        self.assertTrue(allowed("admin.example.com", peer="::ffff:127.0.0.1"))
        self.assertTrue(allowed("", peer=LAN))


if __name__ == "__main__":
    unittest.main()
