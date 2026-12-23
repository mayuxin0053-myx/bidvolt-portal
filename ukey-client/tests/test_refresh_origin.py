"""通过独立的环回桥接端口验证自动换址，不访问用户的工作站或配置。"""
from __future__ import annotations

import http.client
import json
import os
import secrets
import sys
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import portal_settings_dialog as portal
import workbench_bridge as wb


class RefreshOriginTests(unittest.TestCase):
    old = "http://192.168.10.10"
    new = "http://192.168.10.20"
    site = "http://127.0.0.1:5173"
    headers = {"Origin": site, "X-BidVolt-Bridge": "1"}
    user = {"username": "tester", "id": 7}

    def setUp(self):
        self.token = secrets.token_hex(16)
        self.session = wb.WorkbenchSessionManager()
        save = patch.object(wb.app_config, "save_workbench_url_only")
        self.save = save.start()
        self.addCleanup(save.stop)
        self.login(self.old)
        self.save.reset_mock()
        self.bridge = portal.PortalBridgeServer(Mock(), port=0, workbench_session=self.session)
        self.assertTrue(self.bridge.start())
        self.addCleanup(self.bridge.stop)

    def login(self, origin):
        response = {"user": self.user, "helper_token": self.token}
        with patch.object(wb, "_http_request_json", return_value=(200, response)):
            self.session.login(origin, "tester", "test-only")

    def request(self, destination, expected, headers=None, method="POST"):
        conn = http.client.HTTPConnection("127.0.0.1", self.bridge.port, timeout=5)
        try:
            conn.request(method, "/workbench/refresh-origin",
                         json.dumps({"workbench_url": destination}) if method == "POST" else None,
                         self.headers if headers is None else headers)
            response = conn.getresponse()
            body = response.read().decode()
            self.assertEqual(response.status, expected, body)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertNotIn(self.token, body)
            self.assertNotIn("helper_token", body)
            if expected == 403:
                self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            else:
                self.assertEqual(response.getheader("Access-Control-Allow-Origin"), self.site)
            return json.loads(body) if body else {}
        finally:
            conn.close()

    def test_only_portal_post_with_bridge_header(self):
        with patch.object(wb, "_http_request_json") as http:
            for headers in ({}, {"Origin": self.site}, {**self.headers, "Origin": "null"},
                            {**self.headers, "Origin": self.old}, {**self.headers, "Origin": "https://example.org"}):
                self.assertEqual(self.request(self.new, 403, headers)["code"], "ORIGIN_DENIED")
            for origin, method, expected in ((self.old, "POST", 403), (self.site, "GET", 403), (self.site, "POST", 204)):
                self.request(self.new, expected, {"Origin": origin, "Access-Control-Request-Method": method}, "OPTIONS")
            http.assert_not_called()

    def test_ssrf_guards_cannot_be_bypassed_by_manual_trust(self):
        with patch.dict(os.environ, {"BIDBOT_TRUSTED_WORKBENCH_ORIGINS": "https://example.org"}), \
                patch.object(wb, "_http_request_json") as http:
            for origin in ("https://example.org", "http://203.0.113.8", "http://198.18.0.1", "http://169.254.1.2",
                           "http://127.0.0.1:58910", "http://localhost:8080", "http://2130706433:8080",
                           "http://0x7f000001:8080", "http://user@10.1.2.3", "http://10.1.2.3/path",
                           "http://10.1.2.3?x=1", "http://10.1.2.3#id", "http://10.1.2.3\\a", "file:///test"):
                with self.subTest(origin=origin):
                    self.assertEqual(self.request(origin, 400)["code"], "INVALID_ORIGIN")
            same = self.request(self.old + "/", 200)
            self.assertFalse(same["switched"])
            self.assertEqual(same["reason"], "SAME_ORIGIN")
            http.assert_not_called()
            self.save.assert_not_called()

    def test_verified_user_switches_once_without_extending_expiry(self):
        before = self.session.get_session_summary()
        old_epoch = self.session.snapshot_credentials()[-1]
        response = {"user": self.user, "expires_at": wb._fmt_utc(wb._now_utc() + timedelta(hours=2))}
        with patch.object(wb, "_http_request_json", return_value=(200, response)) as http:
            result = self.request(self.new, 200)
            http.assert_called_once_with("GET", self.new + "/api/auth/me",
                                         headers={"X-Helper-Token": self.token}, timeout=6.0)
        self.assertTrue(result["switched"])
        self.assertEqual(result["workbench_url"], self.new)
        self.assertEqual(result["expires_at"], before["expires_at"])
        self.save.assert_called_once_with(self.new)
        self.session.invalidate_if_epoch(old_epoch)
        self.assertEqual(self.session.snapshot_credentials()[:2], (self.new, self.token))

    def test_409_wrong_username_or_id_keeps_old_session(self):
        before = self.session.snapshot_credentials()
        for user in ({}, {"username": "other", "id": 7}, {**self.user, "id": 0}):
            with patch.object(wb, "_http_request_json", return_value=(200, {"user": user})):
                self.assertEqual(self.request(self.new, 409)["code"], "WORKSTATION_USER_MISMATCH")
        self.assertEqual(self.session.snapshot_credentials(), before)
        self.save.assert_not_called()

    def test_401_revokes_session_and_returns_confirmed_login_address_only_once(self):
        with patch.object(wb, "_http_request_json", return_value=(401, {"message": self.token})) as http:
            data = self.request(self.new, 401)
            self.assertEqual((data["code"], data["workbench_url"]), ("SESSION_REVOKED", self.new))
            self.assertFalse(self.session.get_session_summary()["authenticated"])
            self.assertNotIn("workbench_url", self.request(self.old, 401))
            self.save.assert_called_once_with(self.new)
            http.assert_called_once()

    def test_late_success_or_401_after_relogin_cannot_persist_stale_origin(self):
        for status in (200, 401):
            def relogin(*args, **kwargs):
                self.login(self.old)
                return status, {"user": self.user}

            self.save.reset_mock()
            with patch.object(wb, "_http_request_json", side_effect=relogin):
                result = self.request(self.new, 401)
            self.assertNotIn("workbench_url", result)
            self.assertEqual(self.session.snapshot_credentials()[0], self.old)
            self.save.assert_called_once_with(self.old)

    def test_upstream_errors_do_not_echo_body_or_mutate_session(self):
        before = self.session.snapshot_credentials()
        with patch.object(wb, "_http_request_json", return_value=(504, {"message": self.token, "code": self.token})):
            self.assertEqual(self.request(self.new, 504)["code"], "WORKBENCH_TIMEOUT")
        self.assertEqual(self.session.snapshot_credentials(), before)
        self.save.assert_not_called()

    def test_verification_disables_proxies_and_redirects(self):
        with patch.object(wb.urllib.request, "build_opener") as factory:
            factory.return_value.open.side_effect = wb.WorkbenchBridgeError(502, "REDIRECT_BLOCKED", "拒绝重定向")
            self.assertEqual(self.request(self.new, 502)["code"], "REDIRECT_BLOCKED")
            proxy, redirects = factory.call_args.args
            self.assertEqual(proxy.proxies, {})
            with self.assertRaises(wb.WorkbenchBridgeError):
                redirects.redirect_request(None, None, 302, "", {}, self.old)
        self.save.assert_not_called()
