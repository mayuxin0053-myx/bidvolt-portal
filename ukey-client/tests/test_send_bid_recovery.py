"""分片、合并和重送的契约测试，使用临时原包与内存工作站响应。"""
from __future__ import annotations

import hashlib
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import workbench_bridge as wb


class SendBidRecoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        archives = []
        for name in ("a.zip", "b.zip"):
            path = Path(temp.name) / name
            with ZipFile(path, "w") as archive:
                archive.writestr("notice.txt", name)
            archives.append({
                "archive_name": name, "archive_id": name, "path": path,
                "size": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            })
        tasks = Mock()
        tasks.verify_archives_for_send.return_value = ({"notice_id": 123, "lot_code": "D04"}, archives)
        self.session = Mock()
        self.session.snapshot_credentials.return_value = (
            "http://192.168.10.1", "test-only", {"id": 1}, False, 7,
        )
        self.manager = wb.SendBidManager(self.session, tasks)
        self.payload = {"local_task_id": "test-task"}
        self.pid = "p1"
        http = patch.object(wb, "_http_request_json", side_effect=self.respond)
        self.http = http.start()
        self.addCleanup(http.stop)
        self.fault = None

    def respond(self, method, url, **kwargs):
        if self.fault:
            injected = self.fault(method, url, **kwargs)
            if injected is not None:
                return injected
        if url.endswith("/projects"):
            return 200, {"project_id": self.pid}
        if url.endswith("/init"):
            return 201, {"upload_id": kwargs["json_body"]["filename"]}
        if "/chunks/" in url:
            return 200, {}
        if url.endswith("/complete"):
            return 201, {"file_id": url.split("/")[-2]}
        if url.endswith("/parse"):
            return 202, {"run_id": "r1"}
        raise AssertionError(url)

    def calls(self, suffix):
        return [c for c in self.http.call_args_list if c.args[1].endswith(suffix)]

    def send(self, status="submitted"):
        # 等待实际工作线程退出，测试结束后没有遗留线程或防重缓存。
        finished = threading.Event()
        execute = self.manager._run_job

        def run(job_id):
            try:
                execute(job_id)
            finally:
                finished.set()

        with patch.object(self.manager, "_run_job", run):
            started = self.manager.enqueue_send_bid(self.payload)
            self.assertEqual(started["status"], "queued")
            self.assertTrue(finished.wait(5))
        job = self.manager.get_job(started["job_id"])
        self.assertEqual(job["status"], status, job["error"])
        return job

    def test_complete_alone_uses_300_seconds(self):
        job = self.send()
        self.assertEqual(wb.UPLOAD_COMPLETE_TIMEOUT_SEC, 300.0)
        for suffix, count, timeout in (
            ("/projects", 1, 15), ("/init", 2, 15), ("/chunks/0", 2, 30),
            ("/complete", 2, 300), ("/parse", 1, 15),
        ):
            calls = self.calls(suffix)
            self.assertEqual([c.kwargs["timeout"] for c in calls], [timeout] * count)
        self.assertEqual(self.calls("/parse")[0].kwargs["headers"]["Idempotency-Key"], job["idempotency_key"])

    def test_timeout_then_completed_init_does_not_upload_twice(self):
        def timeout(method, url, **kwargs):
            if url.endswith("/b.zip/complete"):
                raise wb.WorkbenchBridgeError(504, "WORKBENCH_TIMEOUT", "合并超时")

        self.fault = timeout
        failed = self.send("failed")
        self.assertEqual(failed["uploaded_count"], 1)
        self.assertEqual(failed["error"]["http_status"], 504)
        self.http.reset_mock()
        self.fault = lambda method, url, **kw: (
            (200, {"status": "completed", "result": {"file_id": "saved"}}) if url.endswith("/init") else None
        )
        job = self.send()
        self.assertEqual(job["archives"][1]["file_id"], "saved")
        self.assertEqual(len(self.calls("/init")), 1)
        self.assertFalse(self.calls("/complete") or self.calls("/chunks/0"))

    def test_submitted_project_rechecked_and_replaced_after_deletion(self):
        first = self.send()
        self.http.reset_mock()
        self.assertEqual(self.manager.enqueue_send_bid(self.payload),
                         {"status": "submitted", "job_id": first["job_id"],
                          "reused": True, "reuse_reason": "already_submitted"})
        self.assertEqual(len(self.calls("/projects")), 1)
        self.assertEqual(self.http.call_count, 1)
        self.pid = "p2"
        self.http.reset_mock()
        second = self.send()
        self.assertEqual(second["project_id"], "p2")
        self.assertNotEqual(first["job_id"], second["job_id"])
        self.assertEqual(first["idempotency_key"], second["idempotency_key"])
        self.assertEqual(len(self.calls("/projects")), 1)
        self.assertEqual(len(self.calls("/init")), 2)
        self.assertEqual(len(self.calls("/p2/parse")), 1)

    def test_project_vanishes_during_upload_or_parse_restarts_all_archives(self):
        for suffix in ("/b.zip/chunks/0", "/parse"):
            with self.subTest(suffix=suffix):
                self.http.reset_mock()
                self.pid = "before" + str(suffix.endswith("parse"))

                def remove_once(method, url, **kwargs):
                    if url.endswith(suffix) and len(self.calls(suffix)) == 1:
                        self.pid += "-new"
                        return 404, {}

                self.fault = remove_once
                job = self.send()
                self.assertEqual(job["project_id"], self.pid)
                self.assertTrue(self.pid.endswith("-new"))
                self.assertEqual(len(self.calls("/init")), 4)
                self.assertEqual(len(self.calls("/" + self.pid + "/parse")), 1)

    def test_single_missing_archive_rotates_only_its_file_id(self):
        def missing(method, url, **kwargs):
            if url.endswith("/b.zip/complete"):
                return (404, {}) if len(self.calls("/b.zip/complete")) == 1 else (200, {"file_id": "new"})

        self.fault = missing
        job = self.send()
        inits = [c.kwargs["json_body"] for c in self.calls("/init")]
        self.assertEqual([c["filename"] for c in inits], ["a.zip", "b.zip", "b.zip"])
        self.assertNotEqual(inits[1]["client_file_id"], inits[2]["client_file_id"])
        self.assertEqual(job["archives"][1]["file_id"], "new")
        self.assertEqual(len(self.calls("/parse")), 1)

    def test_chunk_and_parse_share_one_404_retry_and_clear_invalid_progress(self):
        def both(method, url, **kwargs):
            if url.endswith("/parse") or (url.endswith("/b.zip/chunks/0") and len(self.calls("/b.zip/chunks/0")) == 1):
                return 404, {}

        self.fault = both
        job = self.send("failed")
        self.assertEqual(job["error"]["http_status"], 404)
        self.assertEqual(len(self.calls("/projects")), 2)
        self.assertIsNone(job["project_id"])
        self.assertEqual((job["progress"], job["uploaded_count"]), (0, 0))
        self.assertTrue(all(a["file_id"] is None and a["status"] == "pending" for a in job["archives"]))
        self.fault = None
        self.http.reset_mock()
        self.send()
        self.assertEqual(len(self.calls("/init")), 2)

    def test_failed_project_revalidated_on_resume(self):
        self.fault = lambda method, url, **kw: (503, {}) if url.endswith("/b.zip/complete") else None
        self.assertEqual(self.send("failed")["uploaded_count"], 1)
        self.pid = "p2"
        self.fault = None
        self.http.reset_mock()
        self.assertEqual(self.send()["project_id"], "p2")
        self.assertEqual(len(self.calls("/init")), 2)

    def test_recheck_401_never_returns_cached_success(self):
        self.send()
        self.http.side_effect = None
        self.http.return_value = 401, {"code": "SESSION_REVOKED"}
        with self.assertRaises(wb.WorkbenchBridgeError) as error:
            self.manager.enqueue_send_bid(self.payload)
        self.assertEqual(error.exception.http_status, 401)
        self.session.invalidate_if_epoch.assert_called_once_with(7)

    def test_parse_402_remains_submitted_pending_credits(self):
        self.fault = lambda method, url, **kw: (402, {}) if url.endswith("/parse") else None
        self.assertEqual(self.send()["parse_status"], "pending_credits")
