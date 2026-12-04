import os
import tempfile
import time
import unittest
from unittest import mock

import admin_helper
import server

ETHTOOL = """Settings for enp3s0:
	Supported ports: [ TP ]
	Speed: 1000Mb/s
	Supports Wake-on: pumbg
	Wake-on: d
	Link detected: yes
"""


class PowerTests(unittest.TestCase):
    def test_ethtool_wake_on(self):
        self.assertEqual(admin_helper.parse_ethtool_wol(ETHTOOL), ("pumbg", "d"))
        self.assertEqual(admin_helper.parse_ethtool_wol("Settings for ens3:\n\tLink detected: yes\n"), ("", ""))

    def test_unit_names_its_interface(self):
        text = admin_helper.wol_unit_text("/usr/sbin/ethtool", "enp3s0")
        with mock.patch.object(admin_helper, "read_sys", return_value=text):
            self.assertEqual(admin_helper.wol_unit_iface(), "enp3s0")
        with mock.patch.object(admin_helper, "read_sys", return_value=""):
            self.assertEqual(admin_helper.wol_unit_iface(), "")

    def test_wake_time_limits(self):
        now = int(time.time())
        self.assertEqual(admin_helper.checked_wake_time(str(now + 3600)), now + 3600)
        for bad in ("", "abc", "-5", str(now + 30), str(now + 400 * 86400)):
            with self.assertRaises(ValueError):
                admin_helper.checked_wake_time(bad)

    def test_interface_names(self):
        for name in ("enp3s0", "eth0", "wlp2s0", "eno1"):
            self.assertTrue(server.IFACE_RE.fullmatch(name))
        for bad in ("", "a" * 16, "eth0; reboot", "../x", "en p3"):
            self.assertIsNone(admin_helper.IFACE_RE.fullmatch(bad), bad)

    def test_physical_cards_only(self):
        with tempfile.TemporaryDirectory() as net:
            def card(name, mac, physical=True, wireless=False):
                os.makedirs(os.path.join(net, name))
                if physical:
                    os.makedirs(os.path.join(net, name, "device"))
                if wireless:
                    os.makedirs(os.path.join(net, name, "wireless"))
                for key, value in (("address", mac), ("operstate", "up"), ("speed", "1000")):
                    with open(os.path.join(net, name, key), "w", encoding="utf-8") as handle:
                        handle.write(value + "\n")
            card("lo", "00:00:00:00:00:00", physical=False)
            card("docker0", "02:42:ac:11:00:01", physical=False)
            card("wlp2s0", "aa:bb:cc:00:00:02", wireless=True)
            card("enp3s0", "aa:bb:cc:00:00:01")
            routes = [{"dev": "enp3s0"}]
            addresses = [{"ifname": "enp3s0", "addr_info": [{"local": "192.168.1.10", "broadcast": "192.168.1.255", "prefixlen": 24}]}]
            ran = mock.Mock(stdout=ETHTOOL, returncode=0)
            with mock.patch.object(admin_helper, "NET_DIR", net), \
                    mock.patch.object(admin_helper, "ethtool_binary", return_value="/usr/sbin/ethtool"), \
                    mock.patch.object(admin_helper, "ip_json", side_effect=lambda *a: routes if a[0] == "route" else addresses), \
                    mock.patch.object(admin_helper, "wol_unit_iface", return_value=""), \
                    mock.patch.object(admin_helper.subprocess, "run", return_value=ran):
                cards = admin_helper.network_cards()
        self.assertEqual([c["name"] for c in cards], ["enp3s0", "wlp2s0"])
        wired = cards[0]
        self.assertTrue(wired["default"] and wired["supported"])
        self.assertFalse(wired["enabled"] or wired["persistent"])
        self.assertEqual(wired["addresses"][0]["broadcast"], "192.168.1.255")
        self.assertEqual(wired["speed"], 1000)
        self.assertTrue(cards[1]["wireless"])
        self.assertFalse(cards[1]["supported"])


if __name__ == "__main__":
    unittest.main()
