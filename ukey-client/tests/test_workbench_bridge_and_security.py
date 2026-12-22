import json
import os
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import portal_settings_dialog as portal
import workbench_bridge as wb


class TestBridgeOriginAndHeaderSecurity(unittest.TestCase):
    def test_origin_whitelist_validation(self):
        self.assertTrue(wb.is_trusted_portal_origin("http://127.0.0.1:5173"))
        self.assertTrue(wb.is_trusted_portal_origin("http://localhost:5173"))
        self.assertFalse(wb.is_trusted_portal_origin("https://evil.example.com"))
        self.assertFalse(wb.is_trusted_portal_origin("null"))
        self.assertFalse(wb.is_trusted_portal_origin("*"))

        self.assertTrue(wb.is_trusted_workbench_origin("http://192.168.10.88:8000"))
        self.assertFalse(wb.is_trusted_workbench_origin("http://127.0.0.1:58910"))
        self.assertFalse(wb.is_trusted_workbench_origin("http://127.0.0.1:8080"))

    def test_bridge_denies_untrusted_origin_and_requires_header_on_workbench_routes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"APPDATA": tmp}):
            bridge = portal.PortalBridgeServer(Mock(), port=0)
            self.assertTrue(bridge.start())
            self.addCleanup(bridge.stop)

            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            # 1) Untrusted Origin -> 403 ORIGIN_DENIED + no-store
            req_bad_origin = urllib.request.Request(
                f"http://127.0.0.1:{bridge.port}/status",
                headers={"Origin": "https://evil.example.com"},
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                opener.open(req_bad_origin, timeout=3)
            self.assertEqual(ctx.exception.code, 403)
            self.assertEqual(ctx.exception.headers.get("Cache-Control"), "no-store")
            payload = json.loads(ctx.exception.read().decode("utf-8"))
            self.assertEqual(payload.get("code"), "ORIGIN_DENIED")

            # 2) Trusted Origin on /workbench/session without X-BidVolt-Bridge: 1 -> 403
            req_no_hdr = urllib.request.Request(
                f"http://127.0.0.1:{bridge.port}/workbench/session",
                headers={"Origin": "http://127.0.0.1:5173"},
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx2:
                opener.open(req_no_hdr, timeout=3)
            self.assertEqual(ctx2.exception.code, 403)

            # 3) Trusted Origin + X-BidVolt-Bridge: 1 -> 200 no-store
            req_ok = urllib.request.Request(
                f"http://127.0.0.1:{bridge.port}/workbench/session",
                headers={
                    "Origin": "http://127.0.0.1:5173",
                    "X-BidVolt-Bridge": "1",
                },
            )
            with opener.open(req_ok, timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.headers.get("Cache-Control"), "no-store")
                body = json.loads(resp.read().decode("utf-8"))
                self.assertFalse(body.get("authenticated"))


if __name__ == "__main__":
    unittest.main()
