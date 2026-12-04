import re
import unittest
from pathlib import Path

import server

STATIC = Path(server.STATIC)


class StaticFilesTest(unittest.TestCase):
    def test_every_file_is_served(self):
        served = {filename for filename, _ in server.STATIC_FILES.values()}
        on_disk = {path.name for path in STATIC.iterdir() if path.is_file()}
        self.assertEqual(on_disk - served, set(), "add these to server.py (SCRIPTS or STATIC_FILES)")
        self.assertEqual(served - on_disk, set(), "server.py serves files that do not exist")

    def test_page_loads_the_scripts_in_order(self):
        html = (STATIC / "index.html").read_text(encoding="utf-8")
        loaded = re.findall(r'<script src="/([a-z0-9_-]+)\.js" defer></script>', html)
        self.assertEqual(tuple(loaded), server.SCRIPTS)
        self.assertEqual(loaded[-1], "app", "app.js starts the page, so it must come last")


if __name__ == "__main__":
    unittest.main()
