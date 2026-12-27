#!/usr/bin/env python3
"""Materialize the release tree + ZIP for the official Stock Plugin Hub.

Reads only immutable Git objects, never moves a ref, creates a tag, commits,
uploads anything, or modifies a worktree. Run the normal CI on the source first.
"""
import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tools.build_release_zip import build
from tools.validate_payload import LEGACY_COMMIT, RAW

HUB = "ybx.crosspoint-plugin"
SRC = "src/" + HUB
FILES = {"manifest.json", "device.json", "plugin.json", "plugin.js",
         "config.json", "README.md", "icon.png"}
SHA = re.compile(r"[0-9a-f]{40}")


def git(repo, *args, data=None):
    return subprocess.run(["git", "-C", str(repo), *args], input=data,
                          stdout=subprocess.PIPE, check=True).stdout


def oid(repo, spec):
    return git(repo, "rev-parse", "--verify", spec).decode("ascii").strip()


def tree_entries(repo, tree):
    return git(repo, "ls-tree", "-z", tree).split(b"\x00")[:-1]


def prepare(repo, source, version, output):
    if output.resolve().is_relative_to(repo.resolve()):
        raise ValueError("write the release ZIP outside the source checkout")
    if not SHA.fullmatch(source) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("expected full source commit SHA and stable X.Y.Z version")
    if oid(repo, source + "^{commit}") != source:
        raise ValueError("expected commit, not a tag object")
    legacy = oid(repo, LEGACY_COMMIT + ":" + HUB)
    if oid(repo, source + ":" + HUB) != legacy:
        raise ValueError("source main must retain its legacy 1.7.3 directory")
    payload = oid(repo, source + ":" + SRC)
    blobs = {}
    for entry in tree_entries(repo, payload):
        info, name = entry.split(b"\t", 1)
        mode, kind, blob = info.split()
        if mode != b"100644" or kind != b"blob" or name.decode("ascii") not in FILES:
            raise ValueError("unexpected file or mode in release payload")
        blobs[name.decode("ascii")] = blob.decode("ascii")
    if set(blobs) != FILES:
        raise ValueError("release payload must have exactly the seven Stock files")
    catalog = json.loads(git(repo, "show", source + ":catalog.json"))
    [entry] = catalog["plugins"]
    manifest = json.loads(git(repo, "cat-file", "blob", blobs["manifest.json"]))
    pin = re.fullmatch(re.escape(RAW) + r"([0-9a-f]{40})/" + re.escape(SRC) + "/",
                       entry["base"])
    if not (pin and entry["name"] == manifest["name"] == "ybx" and
            entry["version"] == manifest["version"] == version and
            entry["files"] == manifest["files"] and set(manifest["files"]) == FILES and
            oid(repo, pin[1] + ":" + SRC) == payload):
        raise ValueError("catalog pin, source payload or release version disagree")
    entries = tree_entries(repo, source)
    candidates = [i for i, item in enumerate(entries)
                  if item.split(b"\t", 1)[1].endswith(b".crosspoint-plugin")]
    if len(candidates) != 1 or entries[candidates[0]] != (
            f"040000 tree {legacy}\t{HUB}".encode()):
        raise ValueError("expected a single direct-child Stock plugin directory")
    # Keep every other entry and mode exactly as on the reviewed main commit.
    entries[candidates[0]] = f"040000 tree {payload}\t{HUB}".encode()
    tree = git(repo, "mktree", "-z", data=b"\x00".join(entries) + b"\x00").decode().strip()
    with tempfile.TemporaryDirectory() as tmp:
        package = Path(tmp)
        for name, blob in blobs.items():
            (package / name).write_bytes(git(repo, "cat-file", "blob", blob))
        digest = build(output, package)
    return dict(version=version, source=source, source_tree=oid(repo, source + "^{tree}"),
                release_tree=tree, payload_tree=payload, zip_sha256=digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, help="reviewed and tested full main commit SHA")
    parser.add_argument("--version", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(prepare(Path(__file__).resolve().parents[1], args.source,
                             args.version, args.output), indent=2))
