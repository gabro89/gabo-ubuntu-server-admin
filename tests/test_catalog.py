import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import admin_helper

CATALOG = (Path(__file__).resolve().parent.parent / "static" / "catalog.js").read_text(encoding="utf-8")


class CatalogTests(unittest.TestCase):
    def test_page_and_helper_know_the_same_programs(self):
        page_ids = re.findall(r'^\s+id: "([a-z0-9-]+)"', CATALOG, re.M)
        self.assertEqual(sorted(page_ids), sorted(admin_helper.APPS))

    def test_every_program_has_both_languages(self):
        self.assertEqual(CATALOG.count("    en: {"), len(admin_helper.APPS))
        self.assertEqual(CATALOG.count("    hu: {"), len(admin_helper.APPS))

    def test_kinds_match(self):
        for app_id, app in admin_helper.APPS.items():
            entry = re.search(r'id: "{}",[^\n]*kind: "(\w+)"'.format(re.escape(app_id)), CATALOG)
            self.assertIsNotNone(entry, app_id)
            self.assertEqual(entry.group(1), app["kind"], app_id)

    def test_compose_files_fill_in(self):
        binds = ["192.168.1.20", "127.0.0.1"]
        for app_id, app in admin_helper.APPS.items():
            if app["kind"] != "docker":
                continue
            values = {"media": "/srv/media", "hostname": "home", "uid": 1000, "gid": 1000,
                      "ports": admin_helper.compose_ports(app.get("ports", []), binds)}
            text = app["compose"].format(**values)
            self.assertIn("container_name: " + app["container"], text, app_id)
            self.assertIn("restart: unless-stopped", text, app_id)
            self.assertNotIn("{", text, app_id)
            # every port on exactly these addresses, never on all of them
            self.assertNotIn("network_mode", text, app_id)
            self.assertEqual(admin_helper.bound_addresses(text), binds, app_id)
            self.assertEqual(text.count('      - "'), len(app["ports"]) * len(binds), app_id)

    def test_unknown_programs_are_refused(self):
        for bad in ("", "nope", "../x", "Jellyfin", "a" * 41):
            with self.assertRaises(ValueError):
                admin_helper.app_definition(bad)


class AppStatusTests(unittest.TestCase):
    def status(self, docker_ps, units=None, own=()):
        def run(command, timeout=0):
            return docker_ps()
        with mock.patch.object(admin_helper, "docker_binary", return_value="/usr/bin/docker"), \
                mock.patch.object(admin_helper, "run", side_effect=run), \
                mock.patch.object(admin_helper, "service_units", return_value=units or {}), \
                mock.patch.object(admin_helper.os.path, "isfile", side_effect=lambda path: any(app in path for app in own)), \
                mock.patch.object(admin_helper, "package_installed", return_value=False), \
                mock.patch.object(admin_helper, "app_binds", return_value=["127.0.0.1"]):
            return admin_helper.apps_status()

    def test_a_stopped_docker_is_not_taken_for_missing_programs(self):
        def stopped():
            raise RuntimeError("Cannot connect to the Docker daemon")
        status = self.status(stopped)
        self.assertEqual(status["docker"], {"installed": True, "running": False})
        self.assertTrue(status["jellyfin"]["unknown"])
        self.assertNotIn("unknown", status["samba"])

    def test_programs_of_a_running_docker(self):
        status = self.status(lambda: mock.Mock(stdout="jellyfin\texited\tjellyfin/jellyfin:latest\n"), own=["jellyfin"])
        self.assertEqual(status["docker"], {"installed": True, "running": True})
        self.assertEqual((status["jellyfin"]["installed"], status["jellyfin"]["running"]), (True, False))
        self.assertTrue(status["jellyfin"]["managed"])
        self.assertNotIn("external", status["jellyfin"])
        self.assertNotIn("unknown", status["syncthing"])

    def test_programs_installed_another_way_are_seen(self):
        listing = ("jellyfin\texited\tjellyfin/jellyfin:latest\nmedia\trunning\tlscr.io/linuxserver/jellyfin:10.9\n"
                   "pw\trunning\tvaultwarden/server@sha256:12ab\nui\trunning\tx/jellyfin-vue\n")
        units = {"syncthing@alex.service": True, "AdGuardHome.service": False, "uptime-kuma-backup.service": True}
        status = self.status(lambda: mock.Mock(stdout=listing), units)
        self.assertEqual(status["jellyfin"]["external"], {"kind": "container", "name": "media"})
        self.assertEqual(status["vaultwarden"]["external"], {"kind": "container", "name": "pw"})
        self.assertEqual(status["syncthing"]["external"], {"kind": "service", "name": "syncthing@alex.service"})
        self.assertEqual((status["adguardhome"]["installed"], status["adguardhome"]["running"]), (True, False))
        self.assertFalse(status["uptime-kuma"]["installed"])
        self.assertNotIn("managed", status["jellyfin"])

    def test_an_ubuntu_package_is_seen_while_docker_is_stopped(self):
        def stopped():
            raise RuntimeError("Cannot connect to the Docker daemon")
        status = self.status(stopped, {"jellyfin.service": True})
        self.assertTrue(status["jellyfin"]["running"])
        self.assertNotIn("unknown", status["jellyfin"])

    def test_the_users_own_program_is_neither_doubled_nor_removed(self):
        with mock.patch.object(admin_helper, "docker_binary", return_value=None), \
                mock.patch.object(admin_helper, "service_units", return_value={"jellyfin.service": True}), \
                mock.patch.object(admin_helper, "ensure_docker") as ensure:
            with self.assertRaisesRegex(ValueError, "already installed"):
                admin_helper.install_app("jellyfin", {})
            ensure.assert_not_called()
        with mock.patch.object(admin_helper, "docker_binary", return_value="/usr/bin/docker"), \
                mock.patch.object(admin_helper, "run") as run, self.assertRaisesRegex(ValueError, "not installed from here"):
            admin_helper.remove_app("jellyfin")
        run.assert_not_called()

    def test_adguard_home_set_up_on_the_host_network_stays_there(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(admin_helper, "APPS_DIR", folder):
            app = Path(folder, "adguardhome")
            self.assertFalse(admin_helper.on_host_network("adguardhome"))
            (app / "conf").mkdir(parents=True)
            (app / "compose.yaml").write_text("    network_mode: host\n", encoding="utf-8")
            self.assertFalse(admin_helper.on_host_network("adguardhome"), "never set up: the new way")
            (app / "conf" / "AdGuardHome.yaml").write_text("", encoding="utf-8")
            self.assertTrue(admin_helper.on_host_network("adguardhome"))


class AppAddressTests(unittest.TestCase):
    ROUTES = [{"dst": "default", "gateway": "192.168.1.1", "dev": "enp3s0"}]
    ADDRESSES = [
        {"ifname": "lo", "addr_info": [{"local": "127.0.0.1"}]},
        {"ifname": "enp3s0", "addr_info": [{"local": "192.168.1.20"}, {"local": "192.168.1.21"}]},
        {"ifname": "docker0", "addr_info": [{"local": "172.17.0.1"}]},
        {"ifname": "tailscale0", "addr_info": [{"local": "100.101.102.103"}]},
    ]

    def ip(self, routes, addresses):
        return mock.patch.object(admin_helper, "ip_json", side_effect=lambda *args: routes if args[0] == "route" else addresses)

    def test_the_home_network_address_of_the_default_route(self):
        with self.ip(self.ROUTES, self.ADDRESSES), mock.patch.object(admin_helper, "tailscale_address", return_value=""):
            self.assertEqual(admin_helper.app_binds(), ["192.168.1.20", "192.168.1.21", "127.0.0.1"])
        with self.ip(self.ROUTES, self.ADDRESSES), \
                mock.patch.object(admin_helper, "tailscale_address", return_value="100.101.102.103"):
            self.assertEqual(admin_helper.app_binds(), ["192.168.1.20", "192.168.1.21", "100.101.102.103", "127.0.0.1"])

    def test_a_public_address_is_never_used(self):
        routes = [{"dst": "default", "dev": "eth0"}]
        addresses = [{"ifname": "eth0", "addr_info": [{"local": "203.0.113.7"}]}]
        with self.ip(routes, addresses), mock.patch.object(admin_helper, "tailscale_address", return_value=""):
            binds = admin_helper.app_binds()
        self.assertEqual(binds, ["127.0.0.1"])
        self.assertIn("only through Tailscale", admin_helper.reach_text(binds))

    def test_ports_and_addresses_in_compose_files(self):
        lines = admin_helper.compose_ports([(8384, 8384, "tcp"), (21027, 21027, "udp")], ["192.168.1.20", "127.0.0.1"])
        self.assertEqual(lines.splitlines(), [
            '      - "192.168.1.20:8384:8384"', '      - "192.168.1.20:21027:21027/udp"',
            '      - "127.0.0.1:8384:8384"', '      - "127.0.0.1:21027:21027/udp"',
        ])
        old = 'services:\n  a:\n    ports:\n      - "8096:8096"\n    volumes:\n      - ./config:/config\n'
        self.assertEqual(admin_helper.bound_addresses(old), ["*"])

    def test_a_rebind_changes_only_the_ports(self):
        ports = [(8096, 8096, "tcp"), (1900, 1900, "udp")]
        text = ('services:\n  a:\n    ports:\n      - "192.168.1.9:9096:8096"\n      - "127.0.0.1:9096:8096"\n      - "1900:1900/udp"\n'
                '      - "127.0.0.1:5000:5000"\n    devices:\n      - /dev/dri:/dev/dri\n')
        moved = admin_helper.rebind_compose(text, ports, ["192.168.1.20", "127.0.0.1"])
        self.assertEqual(moved, 'services:\n  a:\n    ports:\n      - "192.168.1.20:9096:8096"\n      - "127.0.0.1:9096:8096"\n'
                                '      - "192.168.1.20:1900:1900/udp"\n      - "127.0.0.1:1900:1900/udp"\n'
                                '      - "127.0.0.1:5000:5000"\n    devices:\n      - /dev/dri:/dev/dri\n')
        self.assertEqual(admin_helper.rebind_compose(moved, ports, ["192.168.1.20", "127.0.0.1"]), moved)

    def test_when_the_ports_must_move(self):
        wanted = ["192.168.1.20", "127.0.0.1"]
        self.assertTrue(admin_helper.needs_rebind(["*"], wanted))                          # before 0.16
        self.assertTrue(admin_helper.needs_rebind(["192.168.1.9", "127.0.0.1"], wanted))   # the address changed
        self.assertFalse(admin_helper.needs_rebind(wanted, wanted))
        # Tailscale stopped for a while: an address that is gone does no harm
        self.assertFalse(admin_helper.needs_rebind(["192.168.1.20", "100.101.102.103", "127.0.0.1"], wanted))


if __name__ == "__main__":
    unittest.main()
