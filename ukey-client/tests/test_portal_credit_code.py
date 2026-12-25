"""v1.1.3 受控完整信用代码桥接接口安全与日志脱敏单元测试。"""
from __future__ import annotations

import http.client
import json
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import portal_settings_dialog as portal
import workbench_bridge as wb

VALID_CODE = "91320100MA1TECT01B"
MASKED_CODE = portal.mask_credit_code(VALID_CODE)


class _LogCapture(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


class TestPortalCreditCodeBridge(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        p_env = patch.dict(os.environ, {"APPDATA": tmp.name})
        p_env.start()
        self.addCleanup(p_env.stop)

        self.cfg = {
            "ecp_username": f"  {VALID_CODE.lower()}  ",
            "enterprise_credit_code": f"  {VALID_CODE.lower()}  ",
            "ecp_password": "dummy-password",
            "ukey_pin": "dummy-pin",
            "enterprise_name": "测试电力设备有限公司",
            "settlement_user_name": "张三",
            "settlement_mobile": "13800000000",
            "download_dir": str(Path(tmp.name) / "downloads"),
            "download_dir_mode": "custom",
        }
        p_cfg = patch.object(portal, "load_portal_config", side_effect=lambda: dict(self.cfg))
        p_cfg.start()
        self.addCleanup(p_cfg.stop)

        self.bridge = portal.PortalBridgeServer(Mock(), port=0)
        self.assertTrue(self.bridge.start())
        self.addCleanup(self.bridge.stop)

    def _raw_request(
        self,
        method: str,
        path: str,
        headers: dict[str, str] | None = None,
        *,
        host_header: str | None = None,
    ) -> tuple[int, http.client.HTTPMessage, str]:
        conn = http.client.HTTPConnection("127.0.0.1", self.bridge.port, timeout=5)
        try:
            conn.putrequest(method, path, skip_host=host_header is not None)
            if host_header is not None:
                conn.putheader("Host", host_header)
            for k, v in (headers or {}).items():
                conn.putheader(k, v)
            conn.endheaders()
            resp = conn.getresponse()
            body = resp.read().decode("utf-8")
            return resp.status, resp.headers, body
        finally:
            conn.close()

    def test_default_status_never_leaks_full_credit_code_and_reports_capability(self) -> None:
        for route in ("/status", "/api/status"):
            status, headers, body = self._raw_request(
                "GET",
                route,
                {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
            )
            self.assertEqual(status, 200, body)
            self.assertEqual(headers.get("Cache-Control"), "no-store")
            self.assertNotIn(VALID_CODE, body)
            self.assertNotIn(VALID_CODE.lower(), body)
            payload = json.loads(body)
            self.assertEqual(payload["version"], "1.1.3")
            self.assertEqual(payload["credit_code_masked"], MASKED_CODE)
            self.assertNotIn("credit_code", payload)
            self.assertIs(payload["capabilities"]["portal_credit_code"], True)

    def test_trusted_portal_origins_with_bridge_header_receive_normalized_credit_code(self) -> None:
        trusted_origins = [
            "https://www.yijutoubiao.com",
            "https://yijutoubiao.com",
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "http://127.0.0.1:5174",
            "http://localhost:5174",
            "http://127.0.0.1:8080",
            "http://localhost:8080",
        ]
        for origin in trusted_origins:
            for route in ("/portal/credit-code", "/api/portal/credit-code"):
                with self.subTest(origin=origin, route=route):
                    status, headers, body = self._raw_request(
                        "GET",
                        route,
                        {"Origin": origin, "X-BidVolt-Bridge": "1"},
                    )
                    self.assertEqual(status, 200, body)
                    self.assertEqual(headers.get("Cache-Control"), "no-store")
                    self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
                    self.assertNotEqual(headers.get("Access-Control-Allow-Origin"), "*")
                    self.assertEqual(headers.get("Vary"), "Origin")
                    payload = json.loads(body)
                    self.assertIs(payload["ok"], True)
                    self.assertIs(payload["configured"], True)
                    self.assertEqual(payload["credit_code"], VALID_CODE)
                    self.assertEqual(payload["credit_code_masked"], MASKED_CODE)
                    self.assertEqual(payload["enterprise_name"], "测试电力设备有限公司")
                    self.assertEqual(payload["user_name"], "张三")

    def test_rejects_untrusted_origin_missing_origin_missing_header_and_bad_host(self) -> None:
        cases = [
            ("missing_origin_and_header", "/portal/credit-code", {}, None),
            ("missing_origin_with_header", "/portal/credit-code", {"X-BidVolt-Bridge": "1"}, None),
            ("missing_bridge_header", "/portal/credit-code", {"Origin": "https://www.yijutoubiao.com"}, None),
            (
                "wrong_bridge_header",
                "/portal/credit-code",
                {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "0"},
                None,
            ),
            (
                "evil_origin",
                "/portal/credit-code",
                {"Origin": "https://evil.example", "X-BidVolt-Bridge": "1"},
                None,
            ),
            (
                "null_origin",
                "/portal/credit-code",
                {"Origin": "null", "X-BidVolt-Bridge": "1"},
                None,
            ),
            (
                "wildcard_origin",
                "/portal/credit-code",
                {"Origin": "*", "X-BidVolt-Bridge": "1"},
                None,
            ),
            (
                "workbench_origin_denied",
                "/portal/credit-code",
                {"Origin": "http://192.168.10.88:8000", "X-BidVolt-Bridge": "1"},
                None,
            ),
            (
                "dns_rebinding_host",
                "/portal/credit-code",
                {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
                "evil.example:58910",
            ),
            (
                "query_string_rejected",
                "/portal/credit-code?extra=1",
                {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
                None,
            ),
            (
                "trailing_slash_origin_rejected",
                "/portal/credit-code",
                {"Origin": "https://www.yijutoubiao.com/", "X-BidVolt-Bridge": "1"},
                None,
            ),
        ]
        for label, route, req_headers, host_hdr in cases:
            with self.subTest(label=label):
                status, resp_headers, body = self._raw_request("GET", route, req_headers, host_header=host_hdr)
                self.assertEqual(status, 403, body)
                self.assertIsNone(resp_headers.get("Access-Control-Allow-Origin"))
                self.assertEqual(resp_headers.get("Cache-Control"), "no-store")
                self.assertNotIn(VALID_CODE, body)
                self.assertNotIn(VALID_CODE.lower(), body)
                self.assertEqual(json.loads(body).get("code"), "ORIGIN_DENIED")

    def test_invalid_or_unconfigured_credit_code_returns_null(self) -> None:
        invalid_codes = [
            "",
            "91320100MA1TECT01C",  # 错误校验位
            "91320100MA1TECT0IB",  # 含非法字符 I
            "913201********T01B",  # 脱敏字符串
            "123456789",           # 9 位组织机构代码
            "000000000000000000",  # 非法登记管理部门码
        ]
        for bad in invalid_codes:
            with self.subTest(bad=bad):
                self.cfg["ecp_username"] = bad
                self.cfg["enterprise_credit_code"] = bad
                status, _, body = self._raw_request(
                    "GET",
                    "/portal/credit-code",
                    {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
                )
                self.assertEqual(status, 200, body)
                payload = json.loads(body)
                self.assertIsNone(payload["credit_code"])

        # 未完成必要配置时，即使信用代码合法也不对外返回
        self.cfg["ecp_username"] = VALID_CODE
        self.cfg["enterprise_credit_code"] = VALID_CODE
        self.cfg["ukey_pin"] = ""
        status, _, body = self._raw_request(
            "GET",
            "/portal/credit-code",
            {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
        )
        self.assertEqual(status, 200, body)
        payload = json.loads(body)
        self.assertIs(payload["configured"], False)
        self.assertIsNone(payload["credit_code"])

    def test_options_preflight_allows_trusted_portal_get_and_blocks_others(self) -> None:
        origin = "https://www.yijutoubiao.com"
        status, headers, _ = self._raw_request(
            "OPTIONS",
            "/portal/credit-code",
            {
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "X-BidVolt-Bridge",
                "Access-Control-Request-Private-Network": "true",
            },
        )
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
        self.assertEqual(headers.get("Access-Control-Allow-Private-Network"), "true")
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        allowed_headers = [h.strip().lower() for h in (headers.get("Access-Control-Allow-Headers") or "").split(",")]
        self.assertIn("x-bidvolt-bridge", allowed_headers)

        # 预检拒绝恶意 Origin、带尾部斜杠 Origin、工作台 Origin、非 GET 方法以及带查询串/尾部斜杠路径
        for bad_path, bad_origin, bad_method in (
            ("/portal/credit-code", "https://evil.example", "GET"),
            ("/portal/credit-code", "https://www.yijutoubiao.com/", "GET"),
            ("/portal/credit-code", "http://192.168.10.88:8000", "GET"),
            ("/portal/credit-code", origin, "POST"),
            ("/portal/credit-code?extra=1", origin, "GET"),
            ("/portal/credit-code/", origin, "GET"),
        ):
            with self.subTest(bad_path=bad_path, bad_origin=bad_origin, bad_method=bad_method):
                st, hdrs, _ = self._raw_request(
                    "OPTIONS",
                    bad_path,
                    {
                        "Origin": bad_origin,
                        "Access-Control-Request-Method": bad_method,
                        "Access-Control-Request-Headers": "X-BidVolt-Bridge",
                    },
                )
                self.assertEqual(st, 403)
                self.assertIsNone(hdrs.get("Access-Control-Allow-Origin"))

    def test_logs_never_contain_plaintext_credit_code(self) -> None:
        capture = _LogCapture()
        root_logger = logging.getLogger()
        root_logger.addHandler(capture)
        self.addCleanup(root_logger.removeHandler, capture)

        for route in ("/status", "/portal/credit-code"):
            st, _, _ = self._raw_request(
                "GET",
                route,
                {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
            )
            self.assertEqual(st, 200)

        # 也验证异常路径与被拒绝路径不打印信用代码
        self._raw_request("GET", "/portal/credit-code", {"Origin": "https://evil.example", "X-BidVolt-Bridge": "1"})
        joined = "\n".join(capture.messages)
        self.assertNotIn(VALID_CODE, joined)
        self.assertNotIn(VALID_CODE.lower(), joined)

    def test_5174_is_trusted_portal_and_forbidden_as_workbench(self) -> None:
        self.assertTrue(wb.is_trusted_portal_origin("http://127.0.0.1:5174"))
        self.assertTrue(wb.is_trusted_portal_origin("http://localhost:5174"))
        self.assertFalse(wb.is_trusted_portal_origin("https://www.yijutoubiao.com/"))
        self.assertFalse(wb.is_trusted_portal_origin("http://127.0.0.1:5174/"))
        self.assertFalse(wb.is_trusted_workbench_origin("http://127.0.0.1:5174"))
        self.assertFalse(wb.is_trusted_workbench_origin("http://localhost:5174"))

    def test_internal_whitespace_credit_code_masks_and_normalizes_consistently(self) -> None:
        self.cfg["ecp_username"] = "  9132 0100\tma1t ect0 1b  "
        self.cfg["enterprise_credit_code"] = self.cfg["ecp_username"]
        st_status, _, status_body = self._raw_request(
            "GET",
            "/status",
            {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
        )
        self.assertEqual(st_status, 200)
        status_payload = json.loads(status_body)
        self.assertEqual(status_payload["credit_code_masked"], MASKED_CODE)

        st_code, _, code_body = self._raw_request(
            "GET",
            "/portal/credit-code",
            {"Origin": "https://www.yijutoubiao.com", "X-BidVolt-Bridge": "1"},
        )
        self.assertEqual(st_code, 200)
        code_payload = json.loads(code_body)
        self.assertEqual(code_payload["credit_code_masked"], MASKED_CODE)
        self.assertEqual(code_payload["credit_code"], VALID_CODE)


if __name__ == "__main__":
    unittest.main()
