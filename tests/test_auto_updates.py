import time
import unittest

import admin_helper

DUMP = '''APT "";
APT::Architecture "amd64";
APT::Periodic "";
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "0";
Unattended-Upgrade::Automatic-Reboot "true";
'''

LOG = """2026-12-02 06:21:03,101 INFO Starting unattended upgrades script
2026-12-02 06:21:03,102 INFO Allowed origins are: o=Ubuntu,a=noble, o=Ubuntu,a=noble-security
2026-12-02 06:21:09,355 INFO Packages that will be upgraded: libssl3t64 openssl
2026-12-02 06:21:09,356 INFO Writing dpkg log to /var/log/unattended-upgrades/unattended-upgrades-dpkg.log
2026-12-02 06:21:31,870 INFO All upgrades installed
2026-12-03 06:40:12,004 INFO Starting unattended upgrades script
2026-12-03 06:40:12,005 INFO Allowed origins are: o=Ubuntu,a=noble, o=Ubuntu,a=noble-security
2026-12-03 06:40:15,511 INFO No packages found that can be upgraded unattended and no pending auto-removals
2026-12-04 06:12:40,300 INFO Starting unattended upgrades script
2026-12-04 06:12:44,900 INFO Packages that will be upgraded: curl
2026-12-04 06:12:50,010 ERROR Installing the upgrades failed!
2026-12-04 06:12:50,011 ERROR error message: 'E:Could not get lock /var/lib/dpkg/lock-frontend'
"""


def local(stamp):
    return int(time.mktime(time.strptime(stamp, "%Y-%m-%d %H:%M:%S")))


class AutoUpdatesTests(unittest.TestCase):
    def test_apt_settings(self):
        values = admin_helper.apt_settings(DUMP)
        self.assertEqual(values["APT::Periodic::Update-Package-Lists"], "1")
        self.assertEqual(values["APT::Periodic::Unattended-Upgrade"], "0")
        self.assertTrue(admin_helper.setting_on(values["APT::Periodic::Update-Package-Lists"]))
        self.assertFalse(admin_helper.setting_on(values["APT::Periodic::Unattended-Upgrade"]))
        self.assertFalse(admin_helper.setting_on(""))
        self.assertTrue(admin_helper.setting_on("always"))

    def test_log_last_run_and_last_upgrade(self):
        last, upgraded = admin_helper.parse_auto_updates_log(LOG)
        self.assertEqual(last["time"], local("2026-12-04 06:12:40"))
        self.assertEqual(last["result"], "error")
        self.assertEqual(last["packages"], ["curl"])
        self.assertIn("Could not get lock", last["errors"][1])
        self.assertEqual(upgraded["time"], local("2026-12-02 06:21:03"))
        self.assertEqual(upgraded["packages"], ["libssl3t64", "openssl"])

    def test_log_nothing_to_do(self):
        last, upgraded = admin_helper.parse_auto_updates_log(LOG.split("2026-12-04")[0])
        self.assertEqual(last["result"], "none")
        self.assertEqual(upgraded["packages"], ["libssl3t64", "openssl"])
        self.assertEqual(admin_helper.parse_auto_updates_log(""), (None, None))

    def test_config_keeps_other_lines(self):
        text = 'APT::Periodic::Update-Package-Lists "0";\nAPT::Periodic::AutocleanInterval "7";\nAPT::Periodic::Unattended-Upgrade "0";\n'
        on = admin_helper.auto_updates_config(text, True)
        self.assertEqual(on.splitlines(), [
            'APT::Periodic::AutocleanInterval "7";',
            'APT::Periodic::Update-Package-Lists "1";',
            'APT::Periodic::Unattended-Upgrade "1";',
            'APT::Periodic::Enable "1";',
        ])
        self.assertNotIn("Enable", admin_helper.auto_updates_config('APT::Periodic::Enable "1";\n', False))
        self.assertIn('APT::Periodic::Unattended-Upgrade "0";', admin_helper.auto_updates_config("", False))
        self.assertIn('APT::Periodic::Update-Package-Lists "1";', admin_helper.auto_updates_config("", False))


if __name__ == "__main__":
    unittest.main()
