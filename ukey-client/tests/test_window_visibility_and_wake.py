import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import desktop_app as desktop
import portal_settings_dialog as portal


def _configured_dict() -> dict[str, str]:
    return {
        "ecp_username": "TEST00000000000001",
        "ecp_password": "dummy-password",
        "ukey_pin": "dummy-pin",
        "enterprise_name": "测试企业有限公司",
        "settlement_user_name": "测试人",
        "settlement_mobile": "10000000001",
    }


class TestWindowVisibilityAndWake(unittest.TestCase):
    def test_second_instance_exits_before_tk_for_settings_and_normal_start(self):
        with patch.object(desktop, "try_wake_existing_instance", return_value=True) as wake, \
             patch.object(desktop, "is_bridge_alive", return_value=True) as alive, \
             patch.object(desktop.tk, "Tk") as tk_cls:
            for args in (["--open-settings"], ["bidbot://settings/"]):
                with patch.object(sys, "argv", ["BidCopilot.exe"] + args):
                    desktop.main()
            self.assertEqual(wake.call_count, 2)
            tk_cls.assert_not_called()

            with patch.object(sys, "argv", ["BidCopilot.exe"]):
                desktop.main()
            alive.assert_called_once()
            tk_cls.assert_not_called()

    def test_main_withdraws_root_before_app_init_unless_debug_flag(self):
        seq: list[object] = []
        fake_root = Mock()
        fake_root.withdraw.side_effect = lambda: seq.append("withdraw")
        fake_app = Mock()
        fake_app._portal_bridge = object()

        def _make_app(_root, *, auto_open_settings, show_main_window):
            seq.append(("init", auto_open_settings, show_main_window))
            return fake_app

        with patch.object(desktop, "try_wake_existing_instance", return_value=False), \
             patch.object(desktop, "is_bridge_alive", return_value=False), \
             patch.object(desktop.tk, "Tk", return_value=fake_root), \
             patch.object(desktop, "DesktopClientApp", side_effect=_make_app):
            for args in ([], ["--open-settings"], ["bidbot://settings/"], ["--show-main"]):
                with patch.object(sys, "argv", ["BidCopilot.exe"] + args):
                    desktop.main()

        self.assertEqual(
            seq,
            [
                "withdraw",
                ("init", False, False),
                "withdraw",
                ("init", True, False),
                "withdraw",
                ("init", True, False),
                ("init", False, True),
            ],
        )

    def test_startup_flow_logs_correct_message_for_configured_vs_unconfigured(self):
        # 1) Unconfigured normal startup -> warns first-run & opens compact settings
        app = Mock()
        app._has_remote_server_config.return_value = False
        app._auto_open_portal_settings = False
        app.get_runtime_config.return_value = {}
        with patch.object(desktop.logger, "info") as info_log:
            desktop.DesktopClientApp._run_startup_flow(app)
        app.open_portal_settings_dialog.assert_called_once()
        info_log.assert_any_call("首次运行或未完成 UKey/结算配置，自动弹出精简合一配置窗")

        # 2) Configured normal startup -> silent background, no dialog
        app.reset_mock()
        app.get_runtime_config.return_value = _configured_dict()
        with patch.object(desktop.logger, "info") as info_log:
            desktop.DesktopClientApp._run_startup_flow(app)
        app.open_portal_settings_dialog.assert_not_called()
        app._enter_local_direct_mode.assert_called_once()
        self.assertFalse(
            any("首次运行或未完成" in str(c.args[0]) for c in info_log.call_args_list if c.args)
        )

        # 3) Configured bidbot://settings/ startup -> opens compact dialog with accurate log
        app.reset_mock()
        app._auto_open_portal_settings = True
        app.get_runtime_config.return_value = _configured_dict()
        with patch.object(desktop.logger, "info") as info_log:
            desktop.DesktopClientApp._run_startup_flow(app)
        app.open_portal_settings_dialog.assert_called_once()
        info_log.assert_any_call("收到设置唤起请求，打开精简合一配置窗")
        self.assertFalse(
            any("首次运行或未完成" in str(c.args[0]) for c in info_log.call_args_list if c.args)
        )

    def test_wake_existing_instance_logs_accurately(self):
        app = Mock()
        app.get_runtime_config.return_value = _configured_dict()
        with patch.object(desktop.logger, "info") as info_log:
            desktop.DesktopClientApp.open_portal_settings_dialog_from_wake(app)
        app.open_portal_settings_dialog.assert_called_once()
        info_log.assert_called_with("收到设置唤起请求，打开精简合一配置窗")

        app.reset_mock()
        app.get_runtime_config.return_value = {}
        with patch.object(desktop.logger, "info") as info_log:
            desktop.DesktopClientApp.open_portal_settings_dialog_from_wake(app)
        app.open_portal_settings_dialog.assert_called_once()
        info_log.assert_called_with("首次运行或未完成 UKey/结算配置，自动弹出精简合一配置窗")

    def test_open_portal_settings_hides_main_and_preserves_open_draft(self):
        app = desktop.DesktopClientApp.__new__(desktop.DesktopClientApp)
        app._show_main_window = False
        app.root = Mock()
        app.root.state.return_value = "normal"
        app._hide_diagnostics = Mock()
        app._portal_settings_dlg = Mock()
        app._portal_settings_dlg.is_alive.return_value = True

        app.open_portal_settings_dialog()
        app._hide_diagnostics.assert_called_once()
        app._portal_settings_dlg.bring_to_front.assert_called_once()
        app._portal_settings_dlg.reload_from_disk.assert_not_called()
        app.root.deiconify.assert_not_called()

    def test_bridge_single_listener_health_and_wake(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"APPDATA": tmp}):
            on_open = Mock()
            bridge = portal.PortalBridgeServer(on_open, port=0)
            self.assertTrue(bridge.start())
            self.addCleanup(bridge.stop)

            self.assertTrue(portal.is_bridge_alive(port=bridge.port))
            other = portal.PortalBridgeServer(Mock(), port=bridge.port)
            self.addCleanup(other.stop)
            self.assertFalse(other.start())

            self.assertTrue(portal.try_wake_existing_instance(port=bridge.port))
            on_open.assert_called_once()


if __name__ == "__main__":
    unittest.main()
