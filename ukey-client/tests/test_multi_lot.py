"""离线回归，使用隔离归档、真实 ZIP、临时环回桥和模拟国网/工作台。"""
from __future__ import annotations

import asyncio
import http.client
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import app_config
import ecp_flow
import local_tasks as local
import portal_settings_dialog as portal
import workbench_bridge as wb

LOTS = [
    {"lot_id": i, "lot_code": f"D{i}", "lot_name": f"材料{i}", "package_count": n}
    for i, n in enumerate([1, 2, 3, 2], 1)
]
NOTICE = {"notice_id": 199, "project_code": "872702", "notice_title": "示例设备采购公告"}


def make_zip(path, value, year=2024):
    with ZipFile(path, "w") as z:
        entries = [("说明.txt", "说明"), ("内容/清单.txt", value)]
        for name, text in (entries if year == 2024 else reversed(entries)):
            item = ZipInfo(name, date_time=(year, 1, 1, 0, 0, 0))
            if year != 2024:
                item.compress_type = ZIP_DEFLATED
            z.writestr(item, text)


class MultiLotTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enter_patch(patch.dict(os.environ, {"APPDATA": tmp.name}))
        self.root = Path(tmp.name)
        self.cfg = dict(download_dir=str(self.root / "output"), download_dir_mode="custom",
                        ecp_username="test", ecp_password="mock", ukey_pin="mock")
        self.events = []
        self.manager = local.LocalDownloadManager(
            config_loader=lambda: self.cfg, auto_start=False, on_change=self.events.append,
        )
        self.year = 2024
        self.robot = object()
        self.ukey_check = self.enter_patch(patch("ukey_login.UKeyClient.check_ukey_available", return_value=(True, "ok")))
        self.open_original = ecp_flow.open_persistent_session
        self.open = self.enter_patch(patch.object(ecp_flow, "open_persistent_session", return_value=self.robot))
        self.close = self.enter_patch(patch.object(ecp_flow, "close_persistent_session"))
        self.flow = self.enter_patch(patch.object(ecp_flow, "ukey_login_test", side_effect=self.download))
        session = Mock()
        session.snapshot_credentials.return_value = ("http://127.0.0.1", "mock", {"id": 7}, False, 0)
        self.send = wb.SendBidManager(session, self.manager)

    def enter_patch(self, p):
        value = p.start()
        self.addCleanup(p.stop)
        return value

    def download(self, **kwargs):
        count = kwargs["expected_package_count"]
        files = []
        for i in range(count):
            path = Path(kwargs["download_dir"]) / f"包{i + 1}.zip"
            make_zip(path, f"{kwargs['lot_code']}-{i}", self.year)
            files.append({"path": str(path), "name": path.name, "size": path.stat().st_size})
        return {"success": True, "downloaded_files": files, "downloaded_package_count": count}

    def execute(self, lots=LOTS, **overrides):
        task = self.manager.enqueue_task({**NOTICE, "lots": lots, **overrides})
        self.manager._run_single_task(task["task_id"])
        return self.manager.get_task(task["task_id"])

    def start_bridge(self):
        self.enter_patch(patch.object(portal, "load_portal_config", return_value=self.cfg))
        self.enter_patch(patch.object(portal, "is_portal_configured", return_value=True))
        bridge = portal.PortalBridgeServer(Mock(), task_manager=self.manager, port=0, send_bid_manager=self.send)
        self.assertTrue(bridge.start())
        self.addCleanup(bridge.stop)
        self.port = bridge.port

    def request(self, route, payload=None, expected=200):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET" if payload is None else "POST", route,
                         json.dumps(payload) if payload is not None else None,
                         {"Origin": "http://127.0.0.1:5173", "X-BidVolt-Bridge": "1",
                          "Content-Type": "application/json"})
            response = conn.getresponse()
            data = json.loads(response.read())
            self.assertEqual(response.status, expected, data)
            return data
        finally:
            conn.close()

    def test_version_and_capabilities(self):
        self.start_bridge()
        for path in ("version.cfg", "app_config.py", "build.cmd", "setup.iss", "../frontend/src/lib/clientInstaller.ts"):
            text = (ROOT / path).read_text(encoding="utf-8")
            self.assertIn("1.1.3", text)
            self.assertNotIn("1.1.2", text)
        for route in ("/status", "/api/status"):
            status = self.request(route)
            self.assertEqual(status["version"], "1.1.3")
            for feature in ("multi_lot_download", "multi_lot_send_bid", "send_bid_dedupe_hint", "portal_credit_code"):
                self.assertIs(status["capabilities"][feature], True)

    def test_http_single_multi_validation_and_dedup(self):
        self.start_bridge()
        old = self.request("/tasks", {**NOTICE, "lot_name": "旧分标", "packages": ["a", "b"]})["task"]
        self.assertEqual((old["lot_name"], old["expected_package_count"]), ("旧分标", 2))
        duplicate = {"lot_code": " ｄ１ ", "lot_name": " 材料1 "}
        task = self.request("/api/tasks", {**NOTICE, "lots": [LOTS[0], duplicate, LOTS[1]]})["task"]
        self.assertEqual([lot["lot_code"] for lot in task["lots"]], ["D1", "D2"])
        self.assertEqual(task["expected_package_count"], 3)
        for extra in ({}, {"lot_name": " "}, {"lots": []}, {"lots": None}, {"lots": "D1"},
                      {"lots": [LOTS[0], {}]}, {"lots": [None]}, {"lots": [{"lot_name": 1}]},
                      {"lots": [{"lot_name": " ", "package_count": 1}]}, {"lots": [{**LOTS[0], "package_count": -1}]}):
            self.request("/api/tasks", {**NOTICE, **extra}, 400)
        self.assertEqual(len(self.manager.list_tasks()), 2)
        self.flow.assert_not_called()

    def test_one_session_directories_progress_and_persisted_metadata(self):
        task = self.execute()
        self.assertEqual(task["status"], "completed", task)
        self.open.assert_awaited_once()
        self.close.assert_awaited_once_with(self.robot)
        self.assertEqual(self.flow.await_count, 4)
        calls = [c.kwargs for c in self.flow.await_args_list]
        self.assertEqual([c["subbid_name"] for c in calls], [lot["lot_name"] for lot in LOTS])
        self.assertTrue(all(c["robot"] is self.robot for c in calls))
        self.assertEqual(len(set(c["download_dir"] for c in calls)), 4)
        self.assertIn("正在下载第 3/4 个分标：材料3", [e["progress_text"] for e in self.events])
        self.assertEqual(len(task["archives"]), 8)
        self.assertEqual(len({a["content_sha256"] for a in task["archives"]}), 8)
        self.assertTrue(all(a["ready"] and a["lot_code"] and a["lot_name"] and len(a["sha256"]) == 64
                            and "stored_filename" not in a for a in task["archives"]))
        self.assertEqual(len(list(Path(task["output_dir"]).rglob("清单.txt"))), 8)
        reloaded = local.LocalDownloadManager(config_loader=lambda: self.cfg, auto_start=False)
        self.assertEqual(reloaded.get_task(task["task_id"])["lots"], task["lots"])

    def test_partial_failure_never_archives_leftover_files(self):
        def fail(**kw):
            result = self.download(**kw)
            if kw["lot_code"] == "D2":
                result.update(success=False, message="批次中断")
            if kw["lot_code"] == "D3":
                result.update(downloaded_package_count=2)
            if kw["lot_code"] == "D4":
                raise RuntimeError("浏览器关闭 mock")
            return result
        self.flow.side_effect = fail
        task = self.execute()
        self.close.assert_awaited_once_with(self.robot)
        self.assertEqual(task["status"], "failed")
        for value in ("成功分标：材料1", "失败分标：材料2", "批次中断", "材料3", "实际下载 2", "材料4", "浏览器关闭"):
            self.assertIn(value, task["error_message"])
        self.assertNotIn("mock", task["error_message"])
        self.assertFalse(task["archives"] or task["output_dir"])
        self.assertFalse(list(app_config.archives_dir().glob("*")))

    def test_failed_session_never_falls_back_to_another_login(self):
        self.open.side_effect = RuntimeError("login")
        task = self.execute()
        self.assertEqual(task["status"], "failed")
        self.assertIn("国网登录失败", task["error_message"])
        self.flow.assert_not_awaited()

    def test_failed_login_closes_partially_open_browser(self):
        robot = AsyncMock()
        robot.login.side_effect = RuntimeError("no session")
        with patch("ecp_robot.ECPBidRobot", return_value=robot), self.assertRaises(RuntimeError):
            asyncio.run(self.open_original(username="demo", password="test", ukey_pin="test"))
        self.close.assert_awaited_once_with(robot)

    def test_session_requires_ukey_without_pin_attempts(self):
        self.ukey_check.return_value = (False, "unavailable")
        with patch("ecp_robot.ECPBidRobot") as browser, self.assertRaisesRegex(RuntimeError, "电子钥匙"):
            asyncio.run(self.open_original(username="demo", password="test", ukey_pin="test"))
        browser.assert_not_called()

    def test_batch_zip_represents_multiple_packages_and_does_not_need_many_files(self):
        def batch(**kw):
            result = self.download(**{**kw, "expected_package_count": 1})
            result["downloaded_package_count"] = kw["expected_package_count"]
            return result
        self.flow.side_effect = batch
        task = self.execute()
        self.assertEqual(task["status"], "completed")
        self.assertEqual(len(task["archives"]), 4)
        self.assertEqual(task["expected_package_count"], 8)
        info, archives = self.manager.verify_archives_for_send(local_task_id=task["task_id"], lots=LOTS)
        self.assertEqual(len(info["lots"]), 4)
        self.assertEqual(len(archives), 4)

    def test_legacy_sources_no_lots_or_content_digest(self):
        sources = [self.execute([lot]) for lot in LOTS]
        for source in sources:
            item = self.manager._get_raw_task_locked(source["task_id"])
            item.pop("lots")
            for archive in item["_archive_records"]:
                archive.pop("lot_name")
                archive.pop("content_sha256")
        ids = [s["task_id"] for s in sources]
        _, items = self.manager.verify_archives_for_send(source_task_ids=ids, notice_id="199", lots=LOTS)
        self.assertEqual(len(items), 8)
        self.assertEqual(len({arc["lot_name"] for arc in items}), 4)
        self.assertTrue(all(arc["content_sha256"] != arc["sha256"] for arc in items))

    def test_content_changes_and_safe_fallback(self):
        path = self.root / "test.zip"
        make_zip(path, "A")
        key = local.compute_archive_content_fingerprint(path, "fallback")
        self.assertNotEqual(key, "fallback")
        make_zip(path, "A", 2025)
        self.assertEqual(local.compute_archive_content_fingerprint(path, "fallback"), key)
        make_zip(path, "B")
        self.assertNotEqual(local.compute_archive_content_fingerprint(path, "fallback"), key)
        with patch.object(local, "_MAX_FINGERPRINT_ENTRIES", 1):
            self.assertEqual(local.compute_archive_content_fingerprint(path, "fallback"), "fallback")
        with patch.object(local, "_MAX_FINGERPRINT_BYTES", 1):
            self.assertEqual(local.compute_archive_content_fingerprint(path, "fallback"), "fallback")
        for data in (b"not zip", b"PK\x03\x04broken"):
            path.write_bytes(data)
            self.assertEqual(local.compute_archive_content_fingerprint(path, "fallback"), "fallback")

    def test_same_content_duplicate_and_deleted_project(self):
        first = self.execute(LOTS[:1])
        self.year += 1
        later = self.execute(LOTS[:1])
        self.open.assert_not_awaited()
        self.assertNotEqual(first["archives"][0]["sha256"], later["archives"][0]["sha256"])
        self.assertEqual(first["archives"][0]["content_sha256"], later["archives"][0]["content_sha256"])
        # 模拟旧助手索引中尚无规范化指纹。
        self.manager._get_raw_task_locked(first["task_id"])["_archive_records"][0].pop("content_sha256")
        with patch.object(wb.threading, "Thread"), patch.object(self.send, "_ensure_project", return_value="p1") as ensure, \
                patch.object(self.send, "_upload_archive", return_value="file") as upload, \
                patch.object(self.send, "_parse_project", return_value=("run", "running")) as parse:
            started = self.send.enqueue_send_bid({"local_task_id": first["task_id"]})
            self.assertIs(started["reused"], False)
            payload = {"local_task_id": later["task_id"]}
            self.assertEqual(self.send.enqueue_send_bid(payload), {**started, "reused": True, "reuse_reason": "in_progress"})
            self.send._run_job(started["job_id"])
            self.assertEqual(self.send.enqueue_send_bid(payload), {
                "job_id": started["job_id"], "status": "submitted", "reused": True,
                "reuse_reason": "already_submitted",
            })
            self.assertEqual(upload.call_count, 1)
            ensure.return_value = "p2"
            rebuilt = self.send.enqueue_send_bid(payload)
            self.assertIs(rebuilt["reused"], False)
            self.send._run_job(rebuilt["job_id"])
            self.assertEqual(self.send.get_job(rebuilt["job_id"])["project_id"], "p2")
            self.assertEqual((upload.call_count, parse.call_count), (2, 2))

    def test_combined_and_four_singles_share_one_project(self):
        joint = self.execute()
        tasks = [self.execute([lot]) for lot in LOTS]
        ids = [t["task_id"] for t in tasks]
        aids = [a["archive_id"] for t in tasks for a in t["archives"]]
        payload = {"notice_id": 199, "lots": LOTS, "source_task_ids": ids, "archive_ids": aids}
        with patch.object(wb.threading, "Thread"), patch.object(self.send, "_ensure_project", return_value="p1") as ensure, \
                patch.object(self.send, "_upload_archive", return_value="file") as upload, \
                patch.object(self.send, "_parse_project", return_value=("run", "running")) as parse:
            single = self.send.enqueue_send_bid({"local_task_id": ids[0]})
            multiple = self.send.enqueue_send_bid(payload)
            self.assertNotEqual(single["job_id"], multiple["job_id"])
            self.assertEqual(self.send.enqueue_send_bid({"local_task_id": joint["task_id"]})["job_id"], multiple["job_id"])
            self.assertEqual(self.send.enqueue_send_bid({"archive_ids": aids[::-1]})["job_id"], multiple["job_id"])
            self.send._run_job(multiple["job_id"])
            job = self.send.get_job(multiple["job_id"])
            self.assertEqual(job["project_name"], "示例设备（4个分标/共8个包）")
            self.assertEqual(job["status"], "submitted")
            self.assertEqual((ensure.call_count, upload.call_count, parse.call_count), (1, 8, 1))
            self.assertEqual(len({a["client_file_id"] for a in job["archives"]}), 8)
            self.assertTrue(all(c.args[0].endswith("/projects/p1") for c in upload.call_args_list))

    def test_mixed_missing_tampered_and_wrong_selection_rejected(self):
        first, second, other = self.execute(LOTS[:1]), self.execute(LOTS[1:2]), self.execute(LOTS[2:3], notice_id=200)
        ids = [first["task_id"], second["task_id"]]
        aids = [a["archive_id"] for t in (first, second) for a in t["archives"]]
        for extra in ({"source_task_ids": ids + [other["task_id"]]}, {"archive_ids": aids[:-1]},
                      {"lots": LOTS}, {"lots": [LOTS[0], {**LOTS[1], "package_count": 1}]},
                      {"archive_ids": aids + ["unknown"]}, {"notice_id": "200"},
                      {"archive_ids": [aids[0], aids[0]]}, {"source_task_ids": "bad"}):
            with self.assertRaises(local.ArchiveValidationError):
                self.manager.verify_archives_for_send(**{"source_task_ids": ids, **extra})
        rec = self.manager._get_raw_task_locked(ids[1])["_archive_records"][0]
        path = app_config.archives_dir() / rec["stored_filename"]
        path.write_bytes(b"changed")
        with self.assertRaises(local.ArchiveValidationError):
            self.manager.verify_archives_for_send(source_task_ids=ids)
        rec["stored_filename"] = "../invalid"
        with self.assertRaises(local.ArchiveValidationError):
            self.manager.verify_archives_for_send(source_task_ids=ids)

    def test_http_send_bid_requires_a_complete_selection(self):
        self.start_bridge()
        joint = self.execute()
        aid = joint["archives"][0]["archive_id"]
        payload = {"local_task_id": joint["task_id"], "notice_id": "199", "lots": LOTS}
        self.request("/api/workbench/send-bid", dict(payload, archive_ids=[aid]), 409)
        with patch.object(self.send, "_run_job"):
            started = self.request("/api/workbench/send-bid", payload, 202)
            self.assertIs(started["reused"], False)
            repeat = self.request("/workbench/send-bid", payload, 202)
            self.assertEqual((repeat["job_id"], repeat["reuse_reason"]), (started["job_id"], "in_progress"))

    def test_set_key_deduplicates_normalized_codes_and_hashes(self):
        first = wb.build_project_idempotency_key("199", lot_codes=[" D1", "D2", "d1"], archive_sha256s=["A", "b", "b"])
        second = wb.build_project_idempotency_key("199", lot_codes=["D2", "D1"], archive_sha256s=["b", "a"])
        self.assertEqual(first, second)
        self.assertNotEqual(first, wb.build_project_idempotency_key("199", "D1", ["a", "b"]))
