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


    def test_no_inline_styles_or_handlers(self):
        for path in [*STATIC.glob("*.js"), STATIC / "index.html"]:
            found = re.findall(r'<[^>`]*\s(?:style|on[a-z]+)=[\"\'][^>]*', path.read_text(encoding="utf-8"))
            self.assertEqual(found, [], path.name + ": the Content-Security-Policy blocks these")


class ReleaseSignersTest(unittest.TestCase):
    def test_the_release_keys_are_an_allowed_signers_file(self):
        text = (Path(server.ROOT) / "release-signers").read_text(encoding="utf-8")
        keys = [line for line in text.splitlines() if line.strip() and not line.startswith("#")]
        self.assertTrue(keys, "servers would refuse every update without a key")
        for line in keys:
            # only the principal, the git namespace and the key: no comment that could carry a name or address
            self.assertRegex(line, r'^\S+ namespaces="git" (ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*$')


if __name__ == "__main__":
    unittest.main()
