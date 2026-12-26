import json
import unittest
from unittest import mock

import admin_helper


def answer(text):
    return mock.Mock(stdout=text, returncode=0)


class ImageUpdateTests(unittest.TestCase):
    def test_only_images_that_moved_on_are_newer(self):
        rows = ("/jellyfin\tjellyfin/jellyfin:latest\tsha256:a\n/kuma\tlouislam/uptime-kuma:1\tsha256:b\n"
                "/own\tmy-build\tsha256:c\n/fixed\tnginx@sha256:9\tsha256:b\n/private\tghcr.io/me/x:1\tsha256:b\n/gone\ty:1\tsha256:d\n")
        images = 'sha256:a\t["jellyfin/jellyfin@sha256:1"]\nsha256:b\t["louislam/uptime-kuma@sha256:2"]\nsha256:c\tnull\n'
        latest = {"jellyfin/jellyfin:latest": "sha256:5", "louislam/uptime-kuma:1": "sha256:2"}
        with mock.patch.object(admin_helper, "docker_binary", return_value="docker"), \
                mock.patch.object(admin_helper, "run", side_effect=[answer("1 2 3"), answer(rows)]), \
                mock.patch.object(admin_helper.subprocess, "run", return_value=answer(images)), \
                mock.patch.object(admin_helper, "registry_digest", side_effect=latest.get):
            self.assertEqual(admin_helper.image_updates(), {"newer": ["jellyfin"], "unknown": ["private"]})

    def test_no_docker(self):
        with mock.patch.object(admin_helper, "docker_binary", return_value=None):
            self.assertEqual(admin_helper.image_updates(), {"newer": [], "unknown": []})

    def digest(self, image, status, body):
        with mock.patch.object(admin_helper.socket, "socket"), mock.patch.object(admin_helper.socket, "AF_UNIX", 1, create=True), \
                mock.patch.object(admin_helper.http.client, "HTTPConnection") as connection:
            connection.return_value.getresponse.return_value = mock.Mock(status=status, read=lambda: json.dumps(body).encode())
            return admin_helper.registry_digest(image), connection.return_value.request.call_args[0][1]

    def test_the_question_to_docker(self):
        found = {"Descriptor": {"digest": "sha256:5"}}
        self.assertEqual(self.digest("jellyfin/jellyfin", 200, found), ("sha256:5", "/distribution/jellyfin/jellyfin:latest/json"))
        self.assertEqual(self.digest("localhost:5000/a:2?x", 200, found)[1], "/distribution/localhost:5000/a:2%3Fx/json")
        self.assertIsNone(self.digest("a:1", 500, {"message": "toomanyrequests"})[0])


class CleanupTests(unittest.TestCase):
    def test_images_in_use_stay(self):
        listing = "sha256:a\tjellyfin/jellyfin\t1.2GB\nsha256:b\tx/y\t10MB\nsha256:0123456789abcdef\t<none>\t5MB\n"
        with mock.patch.object(admin_helper, "run", side_effect=[answer("1"), answer("sha256:b\n"), answer(listing)]):
            images = admin_helper.unused_images("docker")
        self.assertEqual([image["name"] for image in images], ["jellyfin/jellyfin", "0123456789ab"])
        self.assertGreater(images[0]["size"], 10 ** 9)

    def packages(self, *names):
        simulated = "".join("Remv {} [1.0]\n".format(name) for name in names)
        with mock.patch.object(admin_helper, "run", side_effect=[answer(simulated), answer("100\n" * len(names))]), \
                mock.patch.object(admin_helper, "package_priorities", return_value={"bash": ("required", True)}), \
                mock.patch.object(admin_helper.os, "uname", return_value=mock.Mock(release="6.8.0-50-generic"), create=True):
            return admin_helper.unused_packages()

    def test_old_kernels_may_go_the_running_one_may_not(self):
        found = self.packages("linux-image-6.8.0-45-generic", "libx1")
        self.assertEqual((found["blocked"], found["packagesSize"]), ([], 200 * 1024))
        self.assertEqual(self.packages("linux-image-6.8.0-50-generic")["blocked"], ["linux-image-6.8.0-50-generic"])
        self.assertEqual(self.packages("linux-image-generic", "bash", "libx1")["blocked"], ["linux-image-generic", "bash"])

    def test_blocked_packages_are_not_removed(self):
        preview = {"images": [], "packages": ["bash"], "packagesSize": 1, "blocked": ["bash"]}
        with mock.patch.object(admin_helper, "cleanup_preview", return_value=preview), mock.patch.object(admin_helper, "run") as run:
            admin_helper.cleanup()
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
