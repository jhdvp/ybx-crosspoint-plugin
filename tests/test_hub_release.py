import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from tools.prepare_hub_release import FILES, HUB, SRC, git, oid, prepare, tree_entries

ROOT = Path(__file__).resolve().parents[1]


def release_source(repo):
    """For a tagged distribution checkout, the tested source is its sole parent."""
    head = oid(repo, "HEAD")
    version = json.loads(git(repo, "show", head + ":" + SRC + "/manifest.json"))["version"]
    if ("v" + version).encode() in git(repo, "tag", "--points-at", head).splitlines():
        # v1.7.3 and older did not have this layout or this test. Never relax
        # validation for main just because someone attached a tag to it.
        if oid(repo, head + ":" + HUB) == oid(repo, head + ":" + SRC):
            [parent] = git(repo, "show", "-s", "--format=%P", head).decode().split()
            return parent
    return head


class HubReleaseTests(unittest.TestCase):
    def test_only_direct_child_changes_and_bytes_match_zip_and_immutable_source(self):
        source = release_source(ROOT)
        ver = json.loads(git(ROOT, "show", source + ":" + SRC + "/manifest.json"))["version"]
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "stock.zip"
            receipt = prepare(ROOT, source, ver, archive)
            tree = receipt["release_tree"]
            a, b = map(set, (tree_entries(ROOT, source), tree_entries(ROOT, tree)))
            self.assertEqual(len(a-b), 1)
            self.assertEqual(len(b-a), 1)
            self.assertEqual(oid(ROOT, tree + ":" + HUB), oid(ROOT, source + ":" + SRC))
            if source != oid(ROOT, "HEAD"):
                self.assertEqual(tree, oid(ROOT, "HEAD^{tree}"))
            with zipfile.ZipFile(archive) as z:
                self.assertEqual(set(z.namelist()), {"ybx/"} | {"ybx/"+f for f in FILES})
                for f in FILES:
                    self.assertEqual(z.read("ybx/" + f), git(ROOT, "show", tree + ":" + HUB + "/" + f))

    def test_wrong_version_and_mutable_source_rejected_without_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "bad.zip"
            for source, version in (("main", "1.7.5"), (release_source(ROOT), "999.0.0")):
                with self.subTest(source=source, version=version), self.assertRaises(ValueError):
                    prepare(ROOT, source, version, out)
                self.assertFalse(out.exists())
