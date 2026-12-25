"""用 Docker Compose CLI 和 GNU envsubst 离线检查限流配置，不启动容器。"""

import json
import os
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = (ROOT / "nginx/default.conf.template").read_text(encoding="utf-8")
STRICT = {
    "PORTAL_RATE_GENERAL": "20r/s",
    "PORTAL_RATE_RESOLVE": "10r/m",
    "PORTAL_RATE_WRITE": "5r/s",
    "PORTAL_DL_CONN_LIMIT": "4",
    "PORTAL_RESOLVE_BURST": "5",
    "WORKBENCH_RESOLVE_RATE_WINDOW_SEC": "60",
    "WORKBENCH_RESOLVE_RATE_LIMIT_IP": "30",
    "WORKBENCH_RESOLVE_RATE_LIMIT_USER": "15",
}
SHARED = {
    "PORTAL_RATE_GENERAL": "100r/s",
    "PORTAL_RATE_RESOLVE": "120r/m",
    "PORTAL_RATE_WRITE": "30r/s",
    "PORTAL_DL_CONN_LIMIT": "40",
    "PORTAL_RESOLVE_BURST": "30",
    "WORKBENCH_RESOLVE_RATE_LIMIT_IP": "300",
}


def compose_services(example, overrides):
    env = {
        k: v for k, v in os.environ.items()
        if not k.startswith(("COMPOSE_", "PORTAL_", "WORKBENCH_", "OPS_"))
    }
    config = subprocess.check_output(
        [
            "docker", "compose", "--env-file", f"env/.env.{example}.example",
            "-f", "docker-compose.yml", "config", "--format", "json",
        ],
        cwd=ROOT,
        env={**env, **overrides},
    )
    return json.loads(config)["services"]


def render(nginx):
    # 与官方入口脚本一致，对 envsubst 显式指定允许替换的变量。
    allowed = " ".join(f"${{{name}}}" for name in nginx if name.startswith("PORTAL_"))
    return subprocess.check_output(
        ["envsubst", allowed], input=TEMPLATE, encoding="utf-8",
        env={**os.environ, **nginx, "scheme": "unexpected", "uri": "unexpected"},
    )


class RateLimitTests(unittest.TestCase):
    def test_image_defaults_and_examples(self):
        image = (ROOT / "Dockerfile.frontend").read_text(encoding="utf-8").split()
        self.assertIn("NGINX_ENVSUBST_FILTER=^PORTAL_", image)
        for name, value in STRICT.items():
            if name.startswith("PORTAL_"):
                self.assertIn(f"{name}={value}", image)

        example = (ROOT / ".env.example").read_text(encoding="utf-8")
        self.assertEqual(dict(re.findall(r"(?m)^(\w+)=(\S+)$", example)), STRICT)
        self.assertEqual(dict(re.findall(r"(?m)^# (\w+)=(\S+)$", example)), SHARED)

    def check_profile(self, example, overrides):
        expected = {**STRICT, **overrides}
        services = compose_services(example, overrides)
        nginx = services["portal-nginx"]["environment"]
        backend = services["portal-backend"]["environment"]
        for key, value in expected.items():
            target = nginx if key.startswith("PORTAL_") else backend
            self.assertEqual(target[key], value, key)

        conf = render(nginx)
        self.assertNotIn("${PORTAL_", conf)
        self.assertEqual(re.findall(r"\$\w+", conf), re.findall(r"\$\w+", TEMPLATE))
        for zone in ("general", "resolve", "write"):
            rate = expected["PORTAL_RATE_" + zone.upper()]
            self.assertRegex(
                conf,
                rf"limit_req_zone\s+\$binary_remote_addr zone=portal_{zone}:10m\s+rate={rate};",
            )

        limit = expected["PORTAL_DL_CONN_LIMIT"]
        for path in ("/api/client/download/", "/_internal_client_packages/"):
            block = conf.split(f"location ^~ {path} {{", 1)[1].split("}", 1)[0]
            self.assertIn(f"limit_conn portal_dl_conn {limit};", block)
        resolve = conf.split("location = /api/workbench/resolve-by-account {", 1)[1].split("}", 1)[0]
        burst = expected["PORTAL_RESOLVE_BURST"]
        self.assertIn(f"limit_req zone=portal_resolve burst={burst} nodelay;", resolve)

    def test_ops_certificate_and_write_limits(self):
        services = compose_services("3090", {
            "OPS_RESOLVE_CA_BUNDLE": "/run/ops-ca/ops.pem",
            "OPS_RESOLVE_TOKEN": "mock-service-token",
            "COMPOSE_PROFILES": "scraper",
        })
        backend = services["portal-backend"]
        self.assertEqual(backend["environment"]["OPS_RESOLVE_CA_BUNDLE"], "/run/ops-ca/ops.pem")
        self.assertEqual(backend["environment"]["OPS_RESOLVE_TOKEN"], "mock-service-token")
        mount = next(v for v in backend["volumes"] if v["target"] == "/run/ops-ca")
        self.assertTrue(mount["read_only"])
        for service in ("portal-nginx", "portal-scraper"):
            self.assertNotIn("OPS_RESOLVE_TOKEN", services[service]["environment"])
            self.assertNotIn("OPS_INTERNAL_TOKEN", services[service]["environment"])
        legacy = TEMPLATE.split("location ^~ /api/storage/ {", 1)[1].split("}", 1)[0]
        self.assertIn("return 404;", legacy)
        for path in ("/api/portal/purchase-inquiries", "/api/portal/download-records"):
            block = TEMPLATE.split(path, 1)[1].split("}", 1)[0]
            self.assertIn("limit_req zone=portal_write", block)
            self.assertIn("client_max_body_size 64k;", block)
            self.assertIn("proxy_no_cache 1;", block)

    def test_ops_ca_mount_paths(self):
        cloud = (ROOT / "env/.env.cloud.example").read_text(encoding="utf-8")
        self.assertIn("OPS_RESOLVE_CA_DIR=/srv/bidvolt-portal/ops-ca", cloud.splitlines())
        for profile, overrides, expected in (
            ("cloud", {}, "/srv/bidvolt-portal/ops-ca"),
            ("3090", {}, "/volumes/ops-ca"),
            ("cloud", {"OPS_RESOLVE_CA_DIR": ""}, "/volumes/ops-ca"),
            ("3090", {"OPS_RESOLVE_CA_DIR": "./volumes/custom ca"}, "/volumes/custom ca"),
        ):
            with self.subTest(profile=profile, expected=expected):
                services = compose_services(profile, overrides)
                mount = next(v for v in services["portal-backend"]["volumes"] if v["target"] == "/run/ops-ca")
                self.assertTrue(mount["read_only"])
                self.assertTrue(mount["source"].replace("\\", "/").endswith(expected), mount["source"])

    def test_ops_ca_directory_preparation_and_permissions(self):
        ps = (ROOT / "scripts/deploy.ps1").read_text(encoding="utf-8")
        self.assertRegex(ps, r'foreach \(\$volKey in @\([^)]*"OPS_RESOLVE_CA_DIR"')
        self.assertIn('"OPS_RESOLVE_CA_DIR" { "./volumes/ops-ca" }', ps)
        self.assertIn("New-Item -ItemType Directory -Path $resolvedDir", ps)
        sh = (ROOT / "scripts/deploy.sh").read_text(encoding="utf-8")
        self.assertIn("read_env_val OPS_RESOLVE_CA_DIR", sh)
        self.assertIn('resolve_dir "${CA_DIR:-./volumes/ops-ca}"', sh)
        self.assertRegex(sh, r'(?m)^mkdir -p .*"\$\{CA_DIR\}"')
        guide = (ROOT / "README_DEPLOY.md").read_text(encoding="utf-8")
        for item in ("ops.pem", "仅含公钥证书", "不含私钥", "UID `10001`", "0755", "0644"):
            self.assertIn(item, guide)

    def test_cloud_defaults(self):
        self.check_profile("cloud", {})

    def test_3090_defaults(self):
        self.check_profile("3090", {})

    def test_shared_gateway(self):
        self.check_profile("3090", SHARED)

    def test_backend_window_and_user_overrides(self):
        self.check_profile("3090", {
            "WORKBENCH_RESOLVE_RATE_WINDOW_SEC": "90",
            "WORKBENCH_RESOLVE_RATE_LIMIT_USER": "10",
        })


if __name__ == "__main__":
    unittest.main()
