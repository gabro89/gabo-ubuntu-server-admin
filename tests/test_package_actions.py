import subprocess
import unittest
from unittest import mock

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


class AptLockTests(unittest.TestCase):
    def test_apt_waits_for_the_lock_instead_of_failing(self):
        done = subprocess.CompletedProcess([], 0, "", "")
        with mock.patch.object(admin_helper.subprocess, "run", return_value=done) as call:
            admin_helper.run(["/usr/bin/apt-get", "remove", "-y", "hello"])
            admin_helper.run(["/usr/bin/systemctl", "restart", "cron.service"])
        self.assertEqual(call.call_args_list[0].args[0], [
            "/usr/bin/apt-get", "-o", "DPkg::Lock::Timeout={}".format(admin_helper.APT_LOCK_WAIT), "remove", "-y", "hello"])
        self.assertEqual(call.call_args_list[1].args[0], ["/usr/bin/systemctl", "restart", "cron.service"])


class PackageUpgradeTests(unittest.TestCase):
    def test_the_lists_are_refreshed_before_one_package_is_upgraded(self):
        with mock.patch.object(admin_helper, "installed_package", side_effect=lambda name: name), \
                mock.patch.object(admin_helper, "run", return_value=mock.Mock(stdout="done")) as run:
            self.assertEqual(admin_helper.upgrade_package("nginx"), "done")
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands[0][1:], ["update"])
        self.assertEqual(commands[1][-3:], ["--only-upgrade", "-y", "nginx"])


class SharePasswordTests(unittest.TestCase):
    def test_line_breaks_and_control_characters_are_refused(self):
        for bad in ("long enough\npassword", "tab\tin the middle", "x" * 129):
            with self.assertRaises(ValueError), mock.patch.object(admin_helper, "main_user") as user:
                admin_helper.samba_setup(bad, [])
            user.assert_not_called()   # refused before anything is changed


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


class SambaConfigTests(unittest.TestCase):
    def test_a_reinstall_replaces_only_our_share(self):
        block = admin_helper.SAMBA_MARK_BEGIN + "\n[share]\n   new = 1\n" + admin_helper.SAMBA_MARK_END
        first = admin_helper.replace_samba_share("[global]\n", block.replace("new", "old"))
        again = admin_helper.replace_samba_share(first + "\n[mine]\n   path = /x\n", block)
        self.assertEqual(again, "[global]\n\n" + block + "\n\n[mine]\n   path = /x\n")
        self.assertEqual(admin_helper.replace_samba_share(again, block), again)


if __name__ == "__main__":
    unittest.main()
