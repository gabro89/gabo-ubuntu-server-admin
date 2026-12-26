import json
import unittest
from pathlib import Path
from unittest import mock

import admin_helper
import server

PS_OUTPUT = "\n".join(json.dumps(item) for item in [
    {
        "ID": "a1b2c3d4e5f6a7b8c9d0", "Names": "jellyfin", "Image": "jellyfin/jellyfin:10.9", "State": "running",
        "Status": "Up 3 days (healthy)", "Ports": "0.0.0.0:8096->8096/tcp, [::]:8096->8096/tcp, 1900/udp",
        "Labels": "com.docker.compose.project=media,com.docker.compose.service=jellyfin",
    },
    {
        "ID": "0f0e0d0c0b0a09080706", "Names": "backup", "Image": "restic/restic", "State": "exited",
        "Status": "Exited (1) 2 hours ago", "Ports": "", "Labels": "",
    },
    {
        "ID": "1112131415161718191a", "Names": "db", "Image": "postgres:16", "State": "running",
        "Status": "Up 3 days (unhealthy)", "Ports": "127.0.0.1:5432->5432/tcp, 0.0.0.0:7000-7001->8000-8001/tcp",
        "Labels": "com.docker.compose.project=media",
    },
])

STATS_OUTPUT = (
    '{"ID":"a1b2c3d4e5f6a7b8c9d0","CPUPerc":"1.25%","MemUsage":"512MiB / 15.5GiB","MemPerc":"3.23%"}\n'
    '{"ID":"1112131415161718191a","CPUPerc":"--","MemUsage":"-- / --","MemPerc":"--"}\n'
)


class ContainerParsingTests(unittest.TestCase):
    def setUp(self):
        stats = admin_helper.parse_stats(STATS_OUTPUT)
        policies = {"a1b2c3d4e5f6": "unless-stopped", "0f0e0d0c0b0a": "no"}
        self.containers = {entry["name"]: entry for entry in admin_helper.parse_containers(PS_OUTPUT, stats, policies)}

    def test_order_is_by_compose_project_then_name(self):
        names = [entry["name"] for entry in admin_helper.parse_containers(PS_OUTPUT)]
        self.assertEqual(names, ["db", "jellyfin", "backup"])

    def test_state_health_exit_code_and_project(self):
        jellyfin, backup, db = self.containers["jellyfin"], self.containers["backup"], self.containers["db"]
        self.assertEqual((jellyfin["id"], jellyfin["project"], jellyfin["health"]), ("a1b2c3d4e5f6", "media", "healthy"))
        self.assertEqual(db["health"], "unhealthy")
        self.assertIsNone(jellyfin["exitCode"])
        self.assertEqual(backup["exitCode"], 1)
        self.assertEqual(backup["project"], "")
        self.assertEqual(jellyfin["restart"], "unless-stopped")
        self.assertEqual(db["restart"], "")

    def test_published_ports_are_merged_and_unpublished_ones_skipped(self):
        self.assertEqual(self.containers["jellyfin"]["ports"], [
            {"port": 8096, "target": 8096, "proto": "tcp", "addresses": ["*"]},
        ])
        self.assertEqual(self.containers["db"]["ports"], [
            {"port": 5432, "target": 5432, "proto": "tcp", "addresses": ["127.0.0.1"]},
            {"port": 7000, "target": 8000, "proto": "tcp", "addresses": ["*"]},
            {"port": 7001, "target": 8001, "proto": "tcp", "addresses": ["*"]},
        ])

    def test_stats_are_read_in_bytes_and_percent(self):
        self.assertEqual(self.containers["jellyfin"]["stats"], {"cpu": 1.25, "memory": 512 * 1024 ** 2, "memPercent": 3.23})
        self.assertEqual(self.containers["db"]["stats"], {"cpu": None, "memory": 0, "memPercent": None})
        self.assertIsNone(self.containers["backup"]["stats"])

    def test_sizes(self):
        self.assertEqual(admin_helper.parse_size("1.5GiB"), int(1.5 * 1024 ** 3))
        self.assertEqual(admin_helper.parse_size("20kB"), 20000)
        self.assertEqual(admin_helper.parse_size("--"), 0)

    def test_container_names_are_checked(self):
        self.assertTrue(admin_helper.CONTAINER_RE.fullmatch("media_jellyfin-1"))
        for bad in ("", "-rm", "a b", "../x", "a;b"):
            self.assertIsNone(admin_helper.CONTAINER_RE.fullmatch(bad), bad)
        self.assertIsNone(server.CONTAINER_RE.fullmatch("--help"))


class ContainerUpdateTests(unittest.TestCase):
    def test_compose_labels_that_come_from_the_image_are_refused(self):
        labels = {"com.docker.compose.project": "x", "com.docker.compose.service": "y",
                  "com.docker.compose.project.working_dir": "/data", "com.docker.compose.project.config_files": "/data/c.yaml"}
        with mock.patch.object(admin_helper, "known_container", return_value=("docker", "x")), \
                mock.patch.object(admin_helper, "container_labels", return_value=labels), \
                mock.patch.object(admin_helper, "run") as run, self.assertRaisesRegex(ValueError, "sets Compose labels"):
            admin_helper.update_container("x")
        self.assertEqual(run.call_count, 1, "only the image was looked up; compose never ran")

    def test_the_outcome_says_whether_there_was_a_newer_image(self):
        labels = {"com.docker.compose.project": "x", "com.docker.compose.service": "x",
                  "com.docker.compose.project.working_dir": "/srv/x"}
        for images, expected in ((["old", "old"], admin_helper.NO_NEWER_IMAGE), (["old", "new"], "Updated to a newer image.")):
            left = list(images)
            with mock.patch.object(admin_helper, "known_container", return_value=("docker", "x")), \
                    mock.patch.object(admin_helper, "container_labels", side_effect=lambda docker, item: labels if item == "x" else {}), \
                    mock.patch.object(admin_helper, "compose_command", return_value=["docker", "compose"]), \
                    mock.patch.object(admin_helper, "run", side_effect=lambda command, timeout: mock.Mock(
                        stdout=left.pop(0) if "inspect" in command else "", stderr="")):
                self.assertTrue(admin_helper.update_container("x").endswith(expected))
        page = (Path(__file__).resolve().parent.parent / "static" / "app.js").read_text(encoding="utf-8")
        self.assertIn(admin_helper.NO_NEWER_IMAGE, page)


class HelperTextTests(unittest.TestCase):
    def test_text_answers_are_decoded(self):
        self.assertEqual(server.helper_text('"line 1\\nline 2"'), "line 1\nline 2")
        self.assertEqual(server.helper_text('{"updates": []}'), '{"updates": []}')
        self.assertEqual(server.helper_text("not json"), "not json")


if __name__ == "__main__":
    unittest.main()
