import json
import shutil
import tempfile
import unittest
from pathlib import Path

from tools.validate_payload import PAYLOAD, validate


class PayloadContractTests(unittest.TestCase):
    def test_manifest_and_device_contract(self):
        self.assertEqual(validate(PAYLOAD), [])

    def test_stock_1614_static_merged_library_and_search(self):
        payload = json.loads((PAYLOAD / "device.json").read_text(encoding="utf-8"))
        manifest = json.loads((PAYLOAD / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["version"], "1.7.2")
        browse = payload["browse"]
        self.assertEqual(browse["format"], "json")
        self.assertEqual(browse["page_size"], 10)
        self.assertNotIn("lists_url", browse)
        self.assertNotIn("lists_headers", browse)
        self.assertNotIn("folder_url", browse["fields"])
        self.assertEqual([v["title"] for v in browse["lists"]], [
            "Все книги", "Читаю", "Хочу прочитать", "Прочитано",
            "Загруженные", "Яндекс Книги", "WB Книги", "ЛитРес — Купленные", "ЛитРес — Подписка",
            "Все книги · по названию", "Все книги · по добавлению", "Все книги · по автору", "Все книги · по прогрессу"])
        base = "https://my.ybx.app/api/v1/crosspoint/"
        self.assertEqual([v["url"].split("?")[0] for v in browse["lists"]], [
            base+"catalog/all", base+"catalog/all", base+"catalog/all",
            base+"catalog/all", base+"catalog/all", base+"catalog",
            base+"wb/catalog", base+"litres/catalog", base+"litres/subscription", *[base+"catalog/all"] * 4,
        ])
        self.assertEqual(
            [v["url"].split("kind=")[1].split("&")[0] for v in browse["lists"][:5]],
            ["all", "reading", "to_read", "done", "uploaded"])
        self.assertIn("/catalog/all?kind=all&q={query}&", browse["search"]["url"])
        self.assertIn("&stock=1", browse["lists"][7]["url"])
        self.assertIn("&stock=1", browse["lists"][6]["url"])
        for entry in browse["lists"]:
            self.assertNotIn("parent", entry)
            if "id" in entry:
                self.assertIn(entry["id"], ("all-by-title", "all-by-added", "all-by-author", "all-by-progress"))
            self.assertIn("v=1.7.2", entry["url"])
        self.assertEqual(payload["token"]["file"], "token.json")
        self.assertEqual(payload["download"]["dest_dir"], "/books/ybx")
        self.assertIn("Bearer {token}", payload["download"]["headers"]["Authorization"])
        self.assertLessEqual((PAYLOAD / "device.json").stat().st_size, 8192)

    def test_1618_catalog_urls_declare_page_size_with_dynamic_limit(self):
        """1.7.2 declares page_size=10; firmware still chooses limit=10 or 11."""
        payload = json.loads((PAYLOAD / "device.json").read_text(encoding="utf-8"))
        manifest = json.loads((PAYLOAD / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["version"], "1.7.2")
        browse = payload["browse"]
        self.assertEqual(browse["page_size"], 10)
        catalog_urls = [browse["url"], browse["search"]["url"]]
        catalog_urls += [entry["url"] for entry in browse["lists"]]
        self.assertEqual(len(catalog_urls), 15)
        for url in catalog_urls:
            with self.subTest(url=url):
                self.assertIn("page_size=10", url)
                # Official firmware substitutes {limit}: 10 on 2.0.0, 11 on
                # older lookahead builds. The server pagination step is the
                # declared page_size, so both see ten books per page.
                self.assertIn("{limit}", url)
                self.assertIn("v=1.7.2", url)
        other_urls = [payload["download"]["url"], payload["auth"]["request"]["url"],
                      payload["auth"]["poll"]["url"]]
        other_urls += [event["request"]["url"] for event in payload["events"].values()
                       if "request" in event]
        for url in other_urls:
            with self.subTest(url=url):
                self.assertNotIn("page_size", url)

    def test_same_version_drift_is_detected(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "canonical"
            shutil.copytree(PAYLOAD, source)
            self.assertEqual(validate(PAYLOAD, source), [])
            (source / "plugin.js").write_bytes((source / "plugin.js").read_bytes() + b"\n// drift\n")
            errors = validate(PAYLOAD, source)
            self.assertIn("payload differs from canonical server: plugin.js", errors)

    def test_rejects_credential_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            manifest = json.loads((replica / "manifest.json").read_text(encoding="utf-8"))
            manifest["files"].append("token.json")
            (replica / "manifest.json").write_text(json.dumps(manifest))
            self.assertTrue(any("unsafe/private file name" in err for err in validate(replica)))

    def test_stock_profile_cannot_require_fork_capabilities(self):
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            manifest_path = replica / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["compatibility"]["requires"] = ["catalog.lists.auth"]
            manifest_path.write_text(json.dumps(manifest))
            self.assertTrue(any("fork-only" in err for err in validate(replica)))

    def test_native_extension_must_not_ship_in_stock(self):
        for metadata_file in ("manifest.json", "plugin.json"):
            with self.subTest(metadata_file=metadata_file), tempfile.TemporaryDirectory() as tmp:
                replica = Path(tmp) / "plugin"
                shutil.copytree(PAYLOAD, replica)
                target = replica / metadata_file
                data = json.loads(target.read_text(encoding="utf-8"))
                data.setdefault("compatibility", {})["requires"] = ["catalog.folders.json"]
                target.write_text(json.dumps(data))
                self.assertTrue(any("fork-only" in e for e in validate(replica)))
        for field in ("lists_url", "folder_url"):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as tmp:
                replica = Path(tmp) / "plugin"
                shutil.copytree(PAYLOAD, replica)
                target = replica / "device.json"
                data = json.loads(target.read_text(encoding="utf-8"))
                if field == "lists_url":
                    data["browse"][field] = "https://my.ybx.app/api/v1/crosspoint/catalog/lists"
                else:
                    data["browse"]["fields"][field] = field
                target.write_text(json.dumps(data))
                self.assertTrue(any("fork-only" in e for e in validate(replica)))

    def test_stock_metadata_must_not_advertise_native_capabilities(self):
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            path = replica / "plugin.json"
            doc = json.loads(path.read_text(encoding="utf-8"))
            doc["capabilities"].append("catalog.folders.json")
            path.write_text(json.dumps(doc))
            self.assertTrue(any("plugin.json.capabilities" in err
                                for err in validate(replica)))

    def test_stock_epub_bearer_never_follows_response_controlled_url(self):
        """Keep the fixed HTTPS origin: row.download_url is not a trusted host."""
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            target = replica / "device.json"
            device = json.loads(target.read_text(encoding="utf-8"))
            original = device["download"]["url"]
            for forged in (
                "{url}",  # an arbitrary row URL could exfiltrate Bearer
                "https://attacker.example/books/{id}/download?v=1.6.17",
                "http://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.6.17",
            ):
                device["download"]["url"] = forged
                target.write_text(json.dumps(device))
                self.assertTrue(any(
                    "fixed same-origin YBX book-id URL" in err
                    for err in validate(replica)
                ), forged)
            device["download"]["url"] = original
            device["download"]["headers"]["Authorization"] = "Bearer PUBLIC"
            target.write_text(json.dumps(device))
            self.assertTrue(any(
                "scope the Bearer token to YBX" in err
                for err in validate(replica)
            ))

    def test_missing_request_version_telemetry_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            device_path = replica / "device.json"
            device = json.loads(device_path.read_text(encoding="utf-8"))
            device["events"]["reader.session"]["request"]["url"] = (
                "https://my.ybx.app/api/v1/crosspoint/events"
            )
            device_path.write_text(json.dumps(device))
            self.assertTrue(any("each catalog, download, and event URL" in err
                                for err in validate(replica)))

    def test_rejects_version_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            replica = Path(tmp) / "plugin"
            shutil.copytree(PAYLOAD, replica)
            manifest = json.loads((replica / "manifest.json").read_text(encoding="utf-8"))
            manifest["version"] = "9.9.9"
            (replica / "manifest.json").write_text(json.dumps(manifest))
            self.assertIn("plugin.json disagrees with manifest id, version or files", validate(replica))


if __name__ == "__main__":
    unittest.main()
