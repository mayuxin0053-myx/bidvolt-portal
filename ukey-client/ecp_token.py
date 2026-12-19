"""从已登录浏览器读取国网采购端 sessionStorage.token。"""

from __future__ import annotations

import json
import time
from typing import Any, Dict, Optional

from selenium.webdriver.remote.webdriver import WebDriver


def read_token_from_driver(driver: WebDriver) -> Dict[str, Any]:
    raw = driver.execute_script("return window.sessionStorage.getItem('token');")
    if not raw:
        raise RuntimeError("sessionStorage 中不存在 token，请先完成登录并进入采购模块")
    if isinstance(raw, dict):
        return raw
    return json.loads(raw)


def get_dd(driver: WebDriver) -> str:
    obj = read_token_from_driver(driver)
    dd = obj.get("dd")
    if not dd:
        raise KeyError("token JSON 缺少 dd 字段")
    return str(dd)


def wait_for_purchase_token(driver: WebDriver, timeout: float = 60.0) -> Dict[str, Any]:
    """进入采购 SPA 后轮询直至 sessionStorage.token 可用且含 dd。"""
    deadline = time.time() + timeout
    last: Optional[Exception] = None
    while time.time() < deadline:
        try:
            obj = read_token_from_driver(driver)
            if obj.get("dd") and obj.get("token"):
                return obj
        except Exception as e:
            last = e
        time.sleep(0.6)
    raise TimeoutError(
        f"{timeout}s 内未拿到含 dd/token 的 sessionStorage.token；最后错误: {last}"
    )
