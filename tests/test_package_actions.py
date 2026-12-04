import unittest

import admin_helper
import packages
import server

SIMULATED_REMOVAL = """Reading package lists...
Building dependency tree...
The following packages will be REMOVED:
  samba samba-vfs-modules
Remv samba-vfs-modules [2:4.15.13+dfsg-0ubuntu1.6]
Remv samba [2:4.15.13+dfsg-0ubuntu1.6]
"""


class RemovalTests(unittest.TestCase):
    def test_simulated_removal_lists_the_packages(self):
        self.assertEqual(admin_helper.parse_simulated_removal(SIMULATED_REMOVAL), ["samba-vfs-modules", "samba"])

    def test_base_system_packages_are_blocked(self):
        priorities = {
            "samba": ("optional", False), "cron": ("important", False), "bash": ("required", True),
            "ubuntu-server": ("optional", False), "openssh-server": ("optional", False), "dash": ("optional", True),
        }
        self.assertEqual(admin_helper.blocked_removals(["samba"], priorities), [])
        self.assertEqual(
            admin_helper.blocked_removals(["samba", "cron", "bash", "ubuntu-server", "openssh-server", "dash"], priorities),
            ["cron", "bash", "ubuntu-server", "openssh-server", "dash"],
        )

    def test_package_names_are_checked(self):
        for good in ("samba", "libc6", "g++-12", "python3.10"):
            self.assertTrue(admin_helper.PACKAGE_RE.fullmatch(good), good)
            self.assertTrue(server.PACKAGE_RE.fullmatch(good), good)
        for bad in ("", "-y", "Samba", "a b", "a;b", "../x", "--purge"):
            self.assertIsNone(admin_helper.PACKAGE_RE.fullmatch(bad), bad)
            self.assertIsNone(server.PACKAGE_RE.fullmatch(bad), bad)


class CategoryTests(unittest.TestCase):
    def test_known_names_come_first_then_the_section(self):
        self.assertEqual(packages.category("jellyfin.service", "jellyfin-server"), "media")
        self.assertEqual(packages.category("smbd.service", "samba", "net"), "files")
        self.assertEqual(packages.category("tailscaled.service", "tailscale"), "network")
        self.assertEqual(packages.category("php8.1-fpm.service", "php8.1-fpm", "php"), "web")
        self.assertEqual(packages.category("docker.service", "docker.io", "admin"), "containers")
        self.assertEqual(packages.category("foo.service", "foo", "universe/utils"), "tools")
        self.assertEqual(packages.category("backup-nas.service"), "other")

    def test_names_match_whole_words_only(self):
        # "named" (BIND) must not catch every unit that merely contains the letters
        self.assertEqual(packages.category("unnamed-thing.service"), "other")
        self.assertEqual(packages.category("named.service", "bind9"), "network")


if __name__ == "__main__":
    unittest.main()
