import tempfile
import unittest
from unittest import mock

import admin_helper

MOUNTS = r"""proc /proc proc rw,nosuid 0 0
/dev/sda2 / ext4 rw,relatime 0 0
/dev/sda1 /boot/efi vfat rw 0 0
/dev/loop3 /snap/core/1 squashfs ro 0 0
/dev/sdb1 /mnt/usb\040disk ext4 rw 0 0
/dev/sdc1 /srv/share ext4 rw 0 0
/dev/sdd1 /mnt/old ext4 ro 0 0
/dev/sda2 /mnt/bind ext4 rw 0 0
systemd-1 /mnt/nas autofs rw 0 0
//nas/backup /mnt/nas cifs rw 0 0
/dev/sde1 /media/user/long/path ext4 rw 0 0
/dev/sde1 /mnt/e ext4 rw 0 0
"""


class BackupTests(unittest.TestCase):
    def test_only_other_writable_disks_are_offered(self):
        found = admin_helper.backup_mounts(admin_helper.parse_mounts(MOUNTS))
        self.assertEqual(found, [("/mnt/e", "/dev/sde1"), ("/mnt/nas", "//nas/backup"), ("/mnt/usb disk", "/dev/sdb1")])

    def test_a_missing_disk_is_refused(self):   # its empty folder is on the system disk, which would fill up
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(admin_helper, "read_sys", return_value=MOUNTS):
            with self.assertRaisesRegex(RuntimeError, "not mounted"):
                admin_helper.backup_base(folder)
            with self.assertRaisesRegex(RuntimeError, "not mounted"):
                admin_helper.backup_base(None)

    def test_options(self):
        check = admin_helper.checked_backup_options
        self.assertEqual(check({"mount": "/mnt/e", "keep": 7, "share": True}, ["/mnt/e"]),
                         {"mount": "/mnt/e", "keep": 7, "share": True})
        for bad in ({"mount": "/", "keep": 7}, {"mount": "/mnt/e", "keep": 0}, {"mount": "/mnt/e", "keep": True},
                    {"mount": "/mnt/e", "keep": "7"}, {"mount": "/mnt/e", "keep": 61}, {}):
            with self.assertRaises(ValueError):
                check(bad, ["/mnt/e"])

    def test_the_newest_ones_are_kept(self):
        names = ["20260103-023000", "20260101-023000", "20260102-023000", ".partial-20260101-000000", "notes"]
        self.assertEqual(admin_helper.old_backups(names, 2), ["20260101-023000"])
        self.assertEqual(admin_helper.old_backups(names, 3), [])

    def test_list(self):
        text = "a/20260101-023000/share.tar.gz\t5\na/20260102-023000/jellyfin.tar.gz\t7\na/.partial-20260103-023000/x.tar.gz\t1\n"
        self.assertEqual(admin_helper.parse_backups(text), [
            {"host": "a", "stamp": "20260102-023000", "items": [{"id": "jellyfin", "size": 7}]},
            {"host": "a", "stamp": "20260101-023000", "items": [{"id": "share", "size": 5}]}])

    def test_restore_names(self):
        for args in (("..", "20260101-023000", "share"), ("a", "../20260101", "share"),
                     ("a", "20260101-023000", "settings"), ("a", "20260101-023000", "samba")):
            with self.assertRaises(ValueError):
                admin_helper.restore_backup(*args)


if __name__ == "__main__":
    unittest.main()
