"""Checks for both generations of stock Plugin Hub: stale catalogue and refreshed index."""
from test_hub_release import release_source

import hashlib
import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FROZEN = ROOT / "ybx.crosspoint-plugin"
SOURCE = ROOT / "src/ybx.crosspoint-plugin"
GOLD = json.loads((ROOT / "tests/stock-1.7.3.sha256.json").read_text())
RAW = "https://raw.githubusercontent.com/jhdvp/ybx-crosspoint-plugin/"
OLD = "dfddac37e549511b0602e745ec792f393fba68b4"

def read_ref(ref, path):
    return subprocess.check_output(["git", "show", f"{ref}:{path}"], cwd=ROOT)

class CatalogCompatibility(unittest.TestCase):
    def test_cached_173_main_url_still_contains_original_seven_files(self):
        # On the special release tag the Hub reads a copy of the newer payload;
        # old mutable URLs still resolve against its reviewed main parent.
        source = release_source(ROOT)
        on_main_source = source == subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()

        def legacy_bytes(name):
            if on_main_source:
                return (FROZEN / name).read_bytes()
            return read_ref(source, f"ybx.crosspoint-plugin/{name}")
        self.assertEqual(json.loads(legacy_bytes("manifest.json"))["version"], "1.7.3")
        self.assertEqual({p.name for p in FROZEN.iterdir()}, set(GOLD))
        self.assertEqual(len(GOLD), 7)
        for name, digest in GOLD.items():
            with self.subTest(file=name):
                original = read_ref(OLD, f"ybx.crosspoint-plugin/{name}")
                self.assertEqual(hashlib.sha256(original).hexdigest(), digest)
                self.assertEqual(legacy_bytes(name), original)
    def test_advertised_index_binds_version_and_every_byte_to_one_git_commit(self):
        entry, = json.loads((ROOT / "catalog.json").read_text())["plugins"]
        match = re.fullmatch(re.escape(RAW) + r"([0-9a-f]{40})/((?:src/)?ybx\.crosspoint-plugin)/",entry["base"])
        self.assertIsNotNone(match)
        sha, path = match.groups()
        target = FROZEN if entry["version"] == "1.7.3" else SOURCE
        if target == FROZEN:
            self.assertEqual((sha, path), (OLD, "ybx.crosspoint-plugin"))
        else:
            self.assertEqual(path, "src/ybx.crosspoint-plugin")
        manifest = json.loads(read_ref(sha, path + "/manifest.json"))
        self.assertEqual((entry["version"], entry["files"]), (manifest["version"], manifest["files"]))
        self.assertEqual(len(set(entry["files"])), 7)
        for name in entry["files"]:
            with self.subTest(file=name):
                self.assertEqual((target / name).read_bytes(), read_ref(sha, f"{path}/{name}"))
