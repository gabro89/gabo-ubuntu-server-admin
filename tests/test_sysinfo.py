import http.server
import os
import socket
import tempfile
import threading
import unittest
from unittest import mock

import admin_helper
import sysinfo

SS_OUTPUT = """LISTEN 0      4096   127.0.0.53%lo:53         0.0.0.0:*    users:(("systemd-resolve",pid=601,fd=14))
LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=812,fd=3))
LISTEN 0      128             [::]:22            [::]:*    users:(("sshd",pid=812,fd=4))
LISTEN 0      511                *:8096             *:*    users:(("jellyfin",pid=990,fd=300))
LISTEN 0      5          127.0.0.1:631        0.0.0.0:*    users:(("cupsd",pid=700,fd=7))
LISTEN 0      4096   192.168.1.10:9000        0.0.0.0:*
"""


class ListeningPortTests(unittest.TestCase):
    def test_ss_output_is_merged_per_port_and_program(self):
        units = {"601": "systemd-resolved.service", "812": "ssh.service", "990": "jellyfin.service", "700": "cups.service"}
        ports = admin_helper.parse_listening(SS_OUTPUT, unit_lookup=units.get)
        by_port = {entry["port"]: entry for entry in ports}
        self.assertEqual([entry["port"] for entry in ports], [22, 53, 631, 8096, 9000])
        self.assertEqual(by_port[22]["addresses"], ["0.0.0.0", "::"])
        self.assertEqual(by_port[22]["unit"], "ssh.service")
        self.assertEqual(by_port[53]["addresses"], ["127.0.0.53"])
        self.assertEqual(by_port[8096]["addresses"], ["*"])
        self.assertEqual(by_port[8096]["process"], "jellyfin")
        self.assertEqual(by_port[9000]["process"], "")

    def test_unit_comes_from_the_cgroup_path(self):
        with tempfile.TemporaryDirectory() as proc:
            os.makedirs(os.path.join(proc, "42"))
            with open(os.path.join(proc, "42", "cgroup"), "w", encoding="utf-8") as handle:
                handle.write("0::/system.slice/jellyfin.service\n")
            os.makedirs(os.path.join(proc, "43"))
            with open(os.path.join(proc, "43", "cgroup"), "w", encoding="utf-8") as handle:
                handle.write("0::/user.slice/user-1000.slice/session-3.scope\n")
            self.assertEqual(admin_helper.unit_of_pid("42", proc), "jellyfin.service")
            self.assertEqual(admin_helper.unit_of_pid("43", proc), "")
            self.assertEqual(admin_helper.unit_of_pid("44", proc), "")

    def test_scope_and_probe_address(self):
        self.assertEqual(sysinfo.scope(["0.0.0.0", "::"]), "all")
        self.assertEqual(sysinfo.scope(["127.0.0.53"]), "local")
        self.assertEqual(sysinfo.scope(["::1", "127.0.0.1"]), "local")
        self.assertEqual(sysinfo.scope(["192.168.1.10"]), "specific")
        self.assertEqual(sysinfo.probe_host(["::"]), "::1")
        self.assertEqual(sysinfo.probe_host(["*"]), "127.0.0.1")
        self.assertEqual(sysinfo.probe_host(["192.168.1.10"]), "192.168.1.10")

    def test_known_non_web_services_are_not_probed(self):
        self.assertFalse(sysinfo.worth_probing({"port": 22, "process": "sshd"}))
        self.assertFalse(sysinfo.worth_probing({"port": 2222, "process": "sshd"}))
        self.assertTrue(sysinfo.worth_probing({"port": 8096, "process": "jellyfin"}))


class WebProbeTests(unittest.TestCase):
    def test_http_server_is_recognised_and_other_protocols_are_not(self):
        http_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler)
        threading.Thread(target=http_server.serve_forever, daemon=True).start()
        banner = socket.socket()
        banner.bind(("127.0.0.1", 0))
        banner.listen()

        def say_banner():
            while True:
                try:
                    connection, _ = banner.accept()
                except OSError:
                    return
                with connection:
                    connection.sendall(b"SSH-2.0-OpenSSH_8.9\r\n")

        threading.Thread(target=say_banner, daemon=True).start()
        try:
            ports = sysinfo.web_schemes([
                {"port": http_server.server_port, "pid": 1, "process": "python", "addresses": ["127.0.0.1"]},
                {"port": banner.getsockname()[1], "pid": 2, "process": "something", "addresses": ["127.0.0.1"]},
            ])
        finally:
            http_server.shutdown()
            http_server.server_close()
            banner.close()
        self.assertEqual(ports[0]["web"], "http")
        self.assertEqual(ports[0]["scope"], "local")
        self.assertEqual(ports[1]["web"], "")


class StatusParsingTests(unittest.TestCase):
    def test_cpu_times_count_iowait_as_idle(self):
        self.assertEqual(sysinfo.cpu_times("cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3\n"), (1000, 850))

    def test_meminfo_is_read_in_bytes(self):
        values = sysinfo.meminfo("MemTotal:       16000000 kB\nMemAvailable:    8000000 kB\nHugePages_Total:       0\n")
        self.assertEqual(values["MemTotal"], 16000000 * 1024)
        self.assertEqual(values["MemAvailable"], 8000000 * 1024)

    def test_disk_mounts_keep_real_file_systems_once(self):
        mounts = sysinfo.disk_mounts(
            "/dev/sda2 / ext4 rw 0 0\n"
            "/dev/sda2 /var/lib/docker/overlay ext4 rw 0 0\n"
            "/dev/sdb1 /mnt/my\\040disk ext4 rw 0 0\n"
            "/dev/sdb1 /srv/bind ext4 rw 0 0\n"
            "/dev/loop3 /snap/core/123 squashfs ro 0 0\n"
            "tmpfs /run tmpfs rw 0 0\n"
            "/dev/sda1 /boot/efi vfat rw 0 0\n"
        )
        self.assertEqual(mounts, [
            ("/dev/sda2", "/", "ext4"),
            ("/dev/sda1", "/boot/efi", "vfat"),
            ("/dev/sdb1", "/srv/bind", "ext4"),
        ])


class HungMountTests(unittest.TestCase):
    def test_a_mount_that_does_not_answer_is_skipped_and_not_asked_again(self):
        release, asked = threading.Event(), []

        def statvfs(path):
            asked.append(path)
            release.wait(5)

        with mock.patch.object(sysinfo.os, "statvfs", statvfs, create=True):
            self.assertIsNone(sysinfo.mount_stat("/hung", timeout=0.05))
            self.assertIsNone(sysinfo.mount_stat("/hung", timeout=0.05))
        release.set()
        self.assertEqual(asked, ["/hung"])

    def test_a_fuse_mount_cannot_hide_a_disk_with_the_same_name(self):
        kinds = [kind for kind in ("ext4", "fuseblk") if kind in sysinfo.DISK_TYPES]
        mounts = sysinfo.disk_mounts("".join("/dev/sda1 /m{} {} rw 0 0\n".format("x" * i, kind) for i, kind in enumerate(kinds)))
        self.assertEqual(sorted(item[2] for item in mounts), sorted(kinds))


if __name__ == "__main__":
    unittest.main()
