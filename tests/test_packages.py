import tempfile
import unittest
from pathlib import Path
from unittest import mock

import packages

STATUS = """Package: ubuntu-server
Status: install ok installed
Priority: optional
Version: 1.481
Depends: ubuntu-standard, openssh-sftp-server | ftp-server
Recommends: cron (>= 3.0), mail-transport-agent

Package: ubuntu-standard
Status: install ok installed
Priority: optional
Version: 1.481
Depends: rsyslog

Package: rsyslog
Status: install ok installed
Priority: important
Version: 8.2112.0-2ubuntu2
Depends: libc6:any (>= 2.34)
Description: reliable system and kernel logging daemon
 Rsyslog is a multi-threaded implementation of syslogd.
 .
 It supports TCP and filtering.

Package: libc6
Status: install ok installed
Priority: optional
Version: 2.35

Package: cron
Status: install ok installed
Priority: optional
Version: 3.0pl1-137ubuntu3

Package: postfix
Status: install ok installed
Priority: optional
Provides: mail-transport-agent
Version: 3.6.4

Package: openssh-sftp-server
Status: install ok installed
Priority: optional
Version: 1:8.9p1

Package: nginx
Status: install ok installed
Priority: optional
Version: 1.18.0-6ubuntu14.4
Depends: nginx-core
Description: small, powerful, scalable web/proxy server
 Nginx ("engine X") is a high-performance web and reverse proxy server.

Package: nginx-core
Status: install ok installed
Priority: optional
Version: 1.18.0-6ubuntu14.4

Package: removed-thing
Status: deinstall ok config-files
Priority: optional
Version: 1.0
"""


class DpkgStatusTests(unittest.TestCase):
    def setUp(self):
        self.packages = packages.parse_dpkg_status(STATUS)

    def test_only_installed_packages_are_read(self):
        self.assertIn("nginx", self.packages)
        self.assertNotIn("removed-thing", self.packages)

    def test_base_system_follows_depends_recommends_and_provides(self):
        base = packages.base_system(self.packages)
        for name in ("ubuntu-server", "ubuntu-standard", "rsyslog", "libc6", "cron", "postfix", "openssh-sftp-server"):
            self.assertIn(name, base)
        self.assertNotIn("nginx", base)
        self.assertNotIn("nginx-core", base)

    def test_description_is_split_into_summary_and_paragraphs(self):
        summary, details = packages.describe(self.packages["rsyslog"])
        self.assertEqual(summary, "reliable system and kernel logging daemon")
        self.assertEqual(details, "Rsyslog is a multi-threaded implementation of syslogd.\n\nIt supports TCP and filtering.")

    def test_simulated_upgrade_lists_new_versions(self):
        output = (
            "NOTE: This is only a simulation!\n"
            "Inst nginx-core [1.18.0-6ubuntu14.4] (1.18.0-6ubuntu14.5 Ubuntu:22.04/jammy-updates [amd64]) []\n"
            "Inst libc6:amd64 [2.35] (2.35-0ubuntu3.8 Ubuntu:22.04/jammy-updates [amd64])\n"
            "Conf nginx-core (1.18.0-6ubuntu14.5 Ubuntu:22.04/jammy-updates [amd64])\n"
        )
        self.assertEqual(packages.parse_simulated_upgrade(output),
                         {"nginx-core": "1.18.0-6ubuntu14.5", "libc6": "2.35-0ubuntu3.8"})


class EnrichTests(unittest.TestCase):
    def test_services_are_grouped_with_version_and_update(self):
        parsed = packages.parse_dpkg_status(STATUS)
        facts = {
            "packages": parsed,
            "base": packages.base_system(parsed),
            "owners": {"nginx.service": "nginx", "rsyslog.service": "rsyslog"},
        }
        with tempfile.TemporaryDirectory() as folder:
            local = Path(folder)
            (local / "my-app.service").write_text("[Service]\n", encoding="utf-8")
            with mock.patch.object(packages, "_facts", return_value=facts), \
                    mock.patch.object(packages, "upgradable", return_value={"nginx": "1.18.0-6ubuntu14.5"}), \
                    mock.patch.multiple(packages, UNIT_DIRS=(local,), LOCAL_UNIT_DIRS=(local,)):
                services = packages.enrich([
                    {"unit": "nginx.service"}, {"unit": "rsyslog.service"},
                    {"unit": "my-app.service"}, {"unit": "generated.service"},
                ])
        by_unit = {service["unit"]: service for service in services}
        self.assertEqual(by_unit["nginx.service"]["group"], "installed")
        self.assertEqual(by_unit["nginx.service"]["version"], "1.18.0-6ubuntu14.4")
        self.assertEqual(by_unit["nginx.service"]["newVersion"], "1.18.0-6ubuntu14.5")
        self.assertEqual(by_unit["nginx.service"]["summary"], "small, powerful, scalable web/proxy server")
        self.assertEqual(by_unit["rsyslog.service"]["group"], "system")
        self.assertEqual(by_unit["rsyslog.service"]["newVersion"], "")
        self.assertEqual(by_unit["my-app.service"]["group"], "installed")
        self.assertEqual(by_unit["my-app.service"]["package"], "")
        self.assertEqual(by_unit["generated.service"]["group"], "system")


if __name__ == "__main__":
    unittest.main()
