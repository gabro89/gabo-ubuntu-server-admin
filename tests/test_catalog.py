import re
import unittest
from pathlib import Path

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
        values = {"media": "/srv/media", "hostname": "home", "uid": 1000, "gid": 1000}
        for app_id, app in admin_helper.APPS.items():
            if app["kind"] != "docker":
                continue
            text = app["compose"].format(**values)
            self.assertIn("container_name: " + app["container"], text, app_id)
            self.assertIn("restart: unless-stopped", text, app_id)
            self.assertNotIn("{", text, app_id)

    def test_unknown_programs_are_refused(self):
        for bad in ("", "nope", "../x", "Jellyfin", "a" * 41):
            with self.assertRaises(ValueError):
                admin_helper.app_definition(bad)


if __name__ == "__main__":
    unittest.main()
