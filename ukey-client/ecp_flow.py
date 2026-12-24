"""
ECP 标书下载自动化流程（浏览器 UKey 登录 + 项目搜索 + 分标选择 + 结算 + 下载）。

对外主入口：``ukey_login_test(...)`` —— 异步函数，接收所有运行参数，
不再依赖模块级全局配置，便于 GUI/Console/单元测试注入。

历史命名 ``simple_test.py`` 已合并进本模块；旧文件仅在 ``test/`` 目录下归档保留。
"""

import asyncio
import builtins as _builtins
import glob
import logging
import os
import re
import sys
import traceback
import time
from pathlib import Path
from typing import Optional

from selenium.common.exceptions import (
    InvalidSessionIdException,
    NoSuchElementException,
    StaleElementReferenceException,
    TimeoutException,
)
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC


logger = logging.getLogger(__name__)


# ─────────────────────────── 把本模块所有 print() 重定向到 logger.info ───────────────────────────
# 保留原始调用风格，避免大规模改写；同时让 GUI / Console 能通过 logging 统一捕获。


def print(*args, sep: str = " ", end: str = "\n", file=None, flush: bool = False):  # noqa: A001
    msg = sep.join(str(a) for a in args).rstrip()
    if msg:
        logger.info(msg)


# 标书购买-项目选择页（不带 token）
BIDFILE_PJT_SEL = (
    "https://ecp.sgcc.com.cn/ecp2.0/purchase/#/main/bidding1/"
    "purchasebidfile/bidfile-pjt-sel"
)

# 付款记录页（当前标书在总览页已不可见时，跳过结算直接进入此页搜索下载）
PAY_RECORD_URL = (
    "https://ecp.sgcc.com.cn/ecp2.0/purchase/#/main/bidding1/"
    "purchasebidfile/pay-record"
)


# ─────────────────────────── 运行期可变配置（通过 ukey_login_test 参数注入） ───────────────────────────
# 不在模块导入期读 config.toml，避免与 GUI/Console 的加载流程打架；
# 这些默认值只是兜底；运行时 `_apply_runtime_config` 会被 ukey_login_test 覆写。

TEST_PROJECT_CODE = ""
TARGET_SUBBID_NAME = ""
TARGET_LOT_CODE = ""
ECP_USERNAME = ""
ECP_PASSWORD = ""
UKEY_PIN = ""
PAGE_CLICK_DELAY_SEC = 1.0
# 下载弹框每批最多勾选的分包数；超过 20 时站点常直接失败，改为多批次 + 多次下载
POPUP_BATCH_MAX = 20
SETTLEMENT_FORM_DATA = {
    "userName": "",
    "mobile": "",
    "orgAddr": "",
    "zip": "",
    "tel": "",
    "email": "",
}


def _sanitize_filename_component(name: str) -> str:
    """剔除 Windows / POSIX 文件名非法字符，供作为下载文件后缀使用。"""
    banned = '<>:"/\\|?*'
    cleaned = "".join("_" if c in banned or ord(c) < 0x20 else c for c in (name or ""))
    return cleaned.strip(" .")


def _apply_runtime_config(
    project_code: str | None = None,
    subbid_name: str | None = None,
    lot_code: str | None = None,
    username: str | None = None,
    password: str | None = None,
    ukey_pin: str | None = None,
    page_click_delay_sec: float | None = None,
    settlement_user_name: str | None = None,
    settlement_mobile: str | None = None,
    settlement_org_addr: str | None = None,
    settlement_zip: str | None = None,
    settlement_tel: str | None = None,
    settlement_email: str | None = None,
    ecp_headless: str | None = None,
    popup_batch_max: int | None = None,
):
    global TEST_PROJECT_CODE, TARGET_SUBBID_NAME, TARGET_LOT_CODE
    global ECP_USERNAME, ECP_PASSWORD, UKEY_PIN, PAGE_CLICK_DELAY_SEC
    global POPUP_BATCH_MAX
    global SETTLEMENT_FORM_DATA

    if project_code is not None:
        TEST_PROJECT_CODE = (project_code or "").strip()
    if subbid_name is not None:
        TARGET_SUBBID_NAME = (subbid_name or "").strip()
    if lot_code is not None:
        TARGET_LOT_CODE = (lot_code or "").strip()
    if username is not None:
        ECP_USERNAME = (username or "").strip()
    if password is not None:
        ECP_PASSWORD = (password or "").strip()
    if ukey_pin is not None:
        UKEY_PIN = (ukey_pin or "").strip()
    if page_click_delay_sec is not None:
        PAGE_CLICK_DELAY_SEC = float(page_click_delay_sec)
    if popup_batch_max is not None:
        try:
            val = int(popup_batch_max)
            if val > 0:
                POPUP_BATCH_MAX = val
        except (TypeError, ValueError):
            pass

    if settlement_user_name is not None:
        SETTLEMENT_FORM_DATA["userName"] = (settlement_user_name or "").strip()
    if settlement_mobile is not None:
        SETTLEMENT_FORM_DATA["mobile"] = (settlement_mobile or "").strip()
    if settlement_org_addr is not None:
        SETTLEMENT_FORM_DATA["orgAddr"] = (settlement_org_addr or "").strip()
    if settlement_zip is not None:
        SETTLEMENT_FORM_DATA["zip"] = (settlement_zip or "").strip()
    if settlement_tel is not None:
        SETTLEMENT_FORM_DATA["tel"] = (settlement_tel or "").strip()
    if settlement_email is not None:
        SETTLEMENT_FORM_DATA["email"] = (settlement_email or "").strip()

    if ecp_headless is not None:
        os.environ["ECP_HEADLESS"] = (ecp_headless or "false").strip()

def wait_user_enter(prompt: str):
    """仅在交互终端中等待回车，避免 EOFError。"""
    try:
        if sys.stdin and sys.stdin.isatty():
            input(prompt)
    except EOFError:
        pass


def print_separator(title: str):
    print("=" * 70)
    print(f"  {title}")
    print("=" * 70)


def print_current_url(driver):
    print(f"当前URL: {driver.current_url}")


def _ensure_row_unchecked(driver, row):
    """如果行已勾选则取消勾选，返回 True 表示执行了取消操作"""
    checkbox = _find_row_checkbox(row)
    checked = "dx-checkbox-checked" in (checkbox.get_attribute("class") or "")
    if checked:
        safe_click(driver, checkbox)
        return True
    return False


def remove_expired_items(driver, wait):
    """移除已过期的标书条目"""
    from datetime import datetime

    print("检查并移除过期条目...")

    # 获取当前日期
    current_date = datetime.now().date()

    # 查找所有包含标书获取截止时间的td元素
    try:
        deadline_cells = driver.find_elements(
            By.XPATH,
            "//td[contains(@aria-label, '标书获取截止时间')]"
        )

        if not deadline_cells:
            print("未找到标书获取截止时间列")
            return

        expired_rows = []
        not_expired_rows = []

        for cell in deadline_cells:
            try:
                aria_label = cell.get_attribute("aria-label")
                # 格式: "列 标书获取截止时间, 值 2026-02-28"
                if "值" in aria_label:
                    date_str = aria_label.split("值")[-1].strip()
                    deadline_date = datetime.strptime(date_str, "%Y-%m-%d").date()
                    row = cell.find_element(By.XPATH, "./ancestor::tr")

                    if deadline_date < current_date:
                        expired_rows.append((row, date_str))
                    else:
                        not_expired_rows.append((row, date_str))
            except Exception as e:
                print(f"解析截止时间失败: {e}")
                continue

        print(f"总条目数: {len(expired_rows) + len(not_expired_rows)}, "
              f"过期: {len(expired_rows)}, 未过期: {len(not_expired_rows)}")

        if not expired_rows:
            print("无过期条目")
            return

        # 第一步：取消所有未过期行的勾选（防止误删）
        for row, ds in not_expired_rows:
            try:
                _ensure_row_unchecked(driver, row)
                time.sleep(0.1)
            except Exception:
                pass

        # 第二步：取消所有过期行的旧勾选状态，确保状态干净
        for row, ds in expired_rows:
            try:
                _ensure_row_unchecked(driver, row)
                time.sleep(0.1)
            except Exception:
                pass

        time.sleep(0.3)

        # 第三步：仅勾选过期行
        checked_count = 0
        for i, (row, ds) in enumerate(expired_rows):
            try:
                if ensure_row_checked(driver, row):
                    checked_count += 1
                    print(f"  已勾选过期行: 截止 {ds}")
                    time.sleep(0.3)
            except Exception as e:
                print(f"  行 {i}: 勾选失败 - {e}")

        if checked_count == 0:
            print("未能勾选任何过期条目，跳过移除")
            return

        print(f"已勾选 {checked_count}/{len(expired_rows)} 个过期条目，点击移除按钮...")
        time.sleep(0.5)

        # 点击"移除"按钮
        remove_btn = wait.until(
            EC.element_to_be_clickable(
                (By.XPATH, "//dx-button[@text='移除']")
            )
        )
        remove_btn.click()
        print("已点击 移除")
        time.sleep(1)

    except Exception as e:
        print(f"移除过期条目时出错: {e}")


def safe_click(driver, element):
    try:
        element.click()
    except Exception:
        driver.execute_script("arguments[0].click();", element)


def click_and_delay(driver, element, delay_sec: float = PAGE_CLICK_DELAY_SEC):
    safe_click(driver, element)
    time.sleep(delay_sec)


def click_button_by_text(driver, wait: WebDriverWait, text: str, timeout: int = 20):
    xpath = (
        f"(//dx-button[@text='{text}']"
        f"|//span[contains(@class,'dx-button-text') and normalize-space()='{text}']"
        f"/ancestor::*[@role='button'][1])[1]"
    )
    btn = WebDriverWait(driver, timeout).until(
        EC.element_to_be_clickable((By.XPATH, xpath))
    )
    click_and_delay(driver, btn)
    return btn


def set_page_size_100(driver, wait: WebDriverWait) -> bool:
    """尽力把分页大小设为 100；找不到分页器或 100 选项时安全跳过。

    DevExtreme 目标 DOM：
        <div class="dx-page-size" role="button"
             aria-label="Display 100 items on page">100</div>

    实现要点：
        - 用 presence_of_element_located 而非 element_to_be_clickable 等待：
          分页器常在页脚且可能被遮挡/出视口，严格"可点击"判定会无谓超时；
        - 显式 scrollIntoView 把 100 选项滚进视口，再交给 safe_click
          （safe_click 已有 JS click 回退）。
        - 数据量 ≤ 默认每页大小时 DevExtreme 隐藏整个分页器，此时软跳过。

    Returns:
        True  —— 已成功切换到 100 条/页
        False —— 跳过（无分页器或 100 选项缺失）；不抛异常
    """
    # 1) 先探测分页器容器；不存在 → 整个分页器被 DevExtreme 隐藏，直接跳过
    try:
        WebDriverWait(driver, 5).until(
            EC.presence_of_element_located(
                (By.CSS_SELECTOR, ".dx-pager, .dx-datagrid-pager, [class*='pager']")
            )
        )
    except TimeoutException:
        print("未检测到分页器（数据量未超出一页或网格未渲染），跳过分页大小设置")
        return False

    # 2) 找 100 选项（按匹配特异性排序）
    candidates = [
        (By.XPATH, "//div[contains(@class,'dx-page-size') and @aria-label='Display 100 items on page']"),
        (By.XPATH, "//div[contains(@class,'dx-page-size') and @role='button' and normalize-space()='100']"),
        (By.XPATH, "//div[contains(@class,'dx-page-size') and not(contains(@class,'dx-page-sizes')) and normalize-space()='100']"),
    ]
    for locator in candidates:
        try:
            el = WebDriverWait(driver, 4).until(EC.presence_of_element_located(locator))
            # 滚入视口后再点，避免被页脚/遮罩挡住
            try:
                driver.execute_script(
                    "arguments[0].scrollIntoView({block: 'center', behavior: 'instant'});",
                    el,
                )
            except Exception:
                pass
            safe_click(driver, el)
            print("已设置每页显示 100 条")
            return True
        except Exception as e:
            logger.debug("set_page_size_100 候选定位器失败: %s -> %s", locator, e)
            continue

    # 3) 分页器在但找不到 100 选项：沿用默认分页大小
    print("分页器存在但未找到 100 选项，沿用默认分页大小（如有遗漏行请人工检查）")
    return False


def click_grid_select_all(driver, max_retries: int = 3):
    """点击表头全选复选框，并验证是否有行被选中，未选中则重试。"""
    for attempt in range(1, max_retries + 1):
        select_all = WebDriverWait(driver, 20).until(
            EC.element_to_be_clickable(
                (
                    By.XPATH,
                    "(//tr[contains(@class,'dx-header-row')]//div[contains(@class,'dx-checkbox-container')]/span[contains(@class,'dx-checkbox-icon')])[1]",
                )
            )
        )
        safe_click(driver, select_all)
        time.sleep(0.5)

        # 验证是否有行被选中
        selected_rows = driver.find_elements(
            By.XPATH,
            "//tr[contains(@class,'dx-selection')]"
        )
        if selected_rows:
            print(f"已执行全选（选中 {len(selected_rows)} 行）")
            return len(selected_rows)

        # 检查是否有数据行（可能表格为空）
        data_rows = driver.find_elements(
            By.XPATH,
            "//tr[contains(@class,'dx-data-row')]"
        )
        if not data_rows:
            print("全选：表格无数据行")
            return 0

        print(f"全选第 {attempt} 次未生效（有 {len(data_rows)} 行数据），重试...")
        # 再次点击切换状态后重试
        safe_click(driver, select_all)
        time.sleep(0.5)

    print(f"全选 {max_retries} 次后仍未选中任何行")
    return 0


def select_tree_item(driver, text: str):
    """在左侧树形控件中选择指定分标名称节点。

    策略：
    1. 先找到包含目标文字的 span 节点
    2. 向上找到 dx-treeview-node 父节点
    3. 如有折叠则先展开
    4. 点击 span 触发选中
    5. 验证右侧表格数据行数是否变化（确认过滤生效）
    """
    # 先记录点击前右侧表格行数
    prev_row_count = len(driver.find_elements(By.CSS_SELECTOR, "tr.dx-data-row"))

    # 找到包含目标文字的 span
    span_el = WebDriverWait(driver, 20).until(
        EC.element_to_be_clickable(
            (
                By.XPATH,
                f"//div[contains(@class,'dx-treeview-item-content')]//span[normalize-space()='{text}']",
            )
        )
    )

    # 向上找 dx-treeview-node 父节点（用 driver 全局 XPath 避免相对路径兼容问题）
    # 注意：实际 DOM 中 dx-treeview-node 可能是 <li> 而非 <div>
    tree_node = None
    try:
        # 先等待包含目标文字的 span 出现（给树形控件渲染时间）
        WebDriverWait(driver, 15).until(
            EC.presence_of_element_located((
                By.XPATH,
                f"//div[contains(@class,'dx-treeview-item-content')]//span[normalize-space()='{text}']",
            ))
        )
        tree_node = driver.find_element(
            By.XPATH,
            f"//div[contains(@class,'dx-treeview-item-content')]//span[normalize-space()='{text}']"
            f"/ancestor::*[contains(@class,'dx-treeview-node')][1]",
        )
    except Exception:
        print(f"未找到 {text} 的 dx-treeview-node 父节点，跳过展开/验证")

    # 如果父节点是折叠状态，先展开
    if tree_node is not None:
        node_class = tree_node.get_attribute("class") or ""
        if "dx-treeview-node-collapsed" in node_class:
            try:
                toggle_icon = tree_node.find_element(By.CSS_SELECTOR, ".dx-treeview-toggle-item")
                safe_click(driver, toggle_icon)
                time.sleep(0.5)
                print(f"已展开父节点以显示: {text}")
            except Exception:
                print(f"展开父节点失败，尝试直接点击")

    # 点击 span 触发选中
    safe_click(driver, span_el)
    time.sleep(2)

    # 验证右侧表格行数是否变化
    curr_row_count = len(driver.find_elements(By.CSS_SELECTOR, "tr.dx-data-row"))
    if curr_row_count != prev_row_count:
        print(f"分标选择后表格行数: {prev_row_count} → {curr_row_count}（过滤已生效）")
    else:
        print(f"分标选择后表格行数未变化（{curr_row_count} 行），可能过滤未生效")


def _find_row_checkbox(row):
    locators = [
        ".//div[contains(@class,'dx-select-checkbox') and contains(@class,'dx-checkbox')]",
        ".//span[contains(@class,'dx-checkbox-icon')]/ancestor::div[contains(@class,'dx-checkbox')][1]",
        ".//div[contains(@class,'dx-checkbox-container')]/span[contains(@class,'dx-checkbox-icon')]/ancestor::div[contains(@class,'dx-checkbox')][1]",
    ]
    for xpath in locators:
        try:
            return row.find_element(By.XPATH, xpath)
        except NoSuchElementException:
            continue
    raise NoSuchElementException("未在行内找到复选框")


def ensure_row_checked(driver, row) -> bool:
    checkbox = _find_row_checkbox(row)
    checked = "dx-checkbox-checked" in (checkbox.get_attribute("class") or "")
    if checked:
        return False
    safe_click(driver, checkbox)
    return True


def select_rows_by_column_value(driver, col_name: str, value: str) -> int:
    return select_rows_by_multi_column(driver, [(col_name, value)])


def _row_matches_condition(row, col_name: str, value: str) -> bool:
    value = str(value).strip()
    if not value:
        return True

    # 1) 行整体文本
    try:
        row_text = (row.text or "").strip()
        if value in row_text:
            return True
    except Exception:
        pass

    # 2) 按单元格逐项判断（aria-label / 可见文本）
    try:
        tds = row.find_elements(By.XPATH, ".//td")
        for td in tds:
            aria = (td.get_attribute("aria-label") or "").strip()
            txt = (td.text or "").strip()
            if col_name and col_name in aria and value in aria:
                return True
            if value and value in txt:
                return True
    except Exception:
        pass

    return False


def select_rows_by_multi_column(driver, conditions: list) -> int:
    """按多列条件勾选行。conditions = [(col_name, value), ...]"""
    try:
        if not conditions:
            return 0

        primary_col, primary_val = conditions[0]
        candidate_xpath = (
            f"//tr[.//td[(contains(@aria-label,'{primary_col}') and contains(@aria-label,'{primary_val}')) "
            f"or contains(normalize-space(), '{primary_val}')] or contains(normalize-space(.), '{primary_val}')]"
        )

        # 至少先等到候选行出现
        try:
            WebDriverWait(driver, 20).until(
                EC.presence_of_element_located((By.XPATH, candidate_xpath))
            )
        except TimeoutException:
            print(f"  未找到匹配行 ({primary_col}={primary_val})")
            # 打印当前表格所有行的文本，方便排查
            all_rows = driver.find_elements(By.XPATH, "//tr")
            for i, r in enumerate(all_rows[:10]):
                try:
                    print(f"  表格行{i}: {r.text[:120]}")
                except Exception:
                    pass
            return 0

        selected = 0
        max_rounds = 8
        for _ in range(max_rounds):
            rows = driver.find_elements(By.XPATH, candidate_xpath)
            if not rows:
                break

            changed = False
            for idx in range(len(rows)):
                try:
                    current_rows = driver.find_elements(By.XPATH, candidate_xpath)
                    if idx >= len(current_rows):
                        continue
                    row = current_rows[idx]
                    if not all(_row_matches_condition(row, c, v) for c, v in conditions):
                        continue
                    if ensure_row_checked(driver, row):
                        selected += 1
                        changed = True
                        time.sleep(0.1)
                except (StaleElementReferenceException, NoSuchElementException):
                    changed = True
                    continue

            if not changed:
                break

        if selected == 0 and len(conditions) > 1:
            print("  [提示] 双条件未命中，回退为首条件勾选")
            return select_rows_by_multi_column(driver, [conditions[0]])

        return selected
    except InvalidSessionIdException:
        print("浏览器会话已断开，无法继续勾选分标行")
        return 0


def fill_input_by_name(driver, name: str, value: str):
    input_el = WebDriverWait(driver, 20).until(
        EC.presence_of_element_located((By.CSS_SELECTOR, f"input[name='{name}']"))
    )
    driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", input_el)
    input_el.clear()
    input_el.send_keys(value)
    print(f"已填写 {name}={value}")


def detect_settlement_stage(driver, timeout_sec: int = 10) -> str:
    """结算后阶段识别：form / pin"""
    end_at = time.time() + timeout_sec
    while time.time() < end_at:
        try:
            if driver.find_elements(By.CSS_SELECTOR, "input[name='userName']"):
                return "form"
        except Exception:
            pass

        try:
            if driver.find_elements(By.CSS_SELECTOR, "input.pin[type='password']"):
                return "pin"
        except Exception:
            pass

        # 某些场景会出现提示弹框，先确认后继续等待
        try:
            confirms = driver.find_elements(
                By.XPATH,
                "//div[contains(@class,'dx-overlay-content')]//span[contains(@class,'dx-button-text') and normalize-space()='确认']/ancestor::*[@role='button'][1]",
            )
            if confirms:
                safe_click(driver, confirms[0])
                print("检测到中间提示弹框，已点击确认")
        except Exception:
            pass

        time.sleep(0.1)

    raise TimeoutException("结算后未进入联系人表单，也未出现PIN输入框")


def goto_download_record_page(driver, wait: WebDriverWait, timeout_sec: int = 30):
    """从获取成功阶段进入“获取记录详情/下载”页面。"""
    # 已经在目标页（存在采购项目编号输入框）
    if driver.find_elements(By.CSS_SELECTOR, "input[name='purprjCode']"):
        print("已在获取记录/下载页面")
        return

    handles_before = set(driver.window_handles)
    xpaths = [
        "//a[contains(normalize-space(),'查看获取记录详情') or contains(normalize-space(),'查看获取详情记录')]",
        "//span[contains(normalize-space(),'查看获取记录详情') or contains(normalize-space(),'查看获取详情记录')]/ancestor::*[@role='button'][1]",
        "//*[contains(normalize-space(),'查看获取记录详情') or contains(normalize-space(),'查看获取详情记录')][self::a or self::button or @role='button']",
    ]

    clicked = False
    end_at = time.time() + timeout_sec
    while time.time() < end_at and not clicked:
        for xp in xpaths:
            try:
                el = driver.find_element(By.XPATH, xp)
                if el.is_displayed():
                    click_and_delay(driver, el)
                    clicked = True
                    print("已点击 查看获取记录详情")
                    break
            except Exception:
                continue
        if not clicked:
            # 若页面已跳转到目标页，则不再点击
            if driver.find_elements(By.CSS_SELECTOR, "input[name='purprjCode']"):
                print("已在获取记录/下载页面")
                return
            time.sleep(1)

    if not clicked and not driver.find_elements(By.CSS_SELECTOR, "input[name='purprjCode']"):
        raise TimeoutException("未找到“查看获取记录详情/查看获取详情记录”入口")

    # 点击后若出现新窗口，切换
    try:
        WebDriverWait(driver, 5).until(
            lambda d: len(d.window_handles) > len(handles_before)
        )
        new_handles = [h for h in driver.window_handles if h not in handles_before]
        if new_handles:
            driver.switch_to.window(new_handles[-1])
            print("已切换到获取记录详情新窗口")
    except Exception:
        pass

    WebDriverWait(driver, 20).until(
        EC.presence_of_element_located((By.CSS_SELECTOR, "input[name='purprjCode']"))
    )


def _handle_choice_page(driver, wait: WebDriverWait) -> None:
    """步骤1：身份选择页 - 点击"供应商主帐号"并切换新窗口。会话级只需执行一次。"""
    print("等待身份选择页 (choice.html)...")
    try:
        WebDriverWait(driver, 15).until(
            lambda d: "choice.html" in d.current_url
        )
        print("已到达身份选择页:", driver.current_url)

        handles_before = set(driver.window_handles)
        supplier_icon = wait.until(
            EC.element_to_be_clickable(
                (By.CSS_SELECTOR, "div.iconfont.icon-jihua.gys")
            )
        )
        click_and_delay(driver, supplier_icon)
        print("已点击 供应商主帐号")

        # 进入新弹窗/新窗口
        try:
            WebDriverWait(driver, 15).until(
                lambda d: len(d.window_handles) > len(handles_before)
            )
            new_handles = [h for h in driver.window_handles if h not in handles_before]
            if new_handles:
                driver.switch_to.window(new_handles[-1])
                print("已切换到新窗口")
        except Exception:
            print("未检测到新窗口，继续使用当前窗口")

        print("身份选择后当前URL:", driver.current_url)
        print_current_url(driver)
    except Exception as e:
        print(f"身份选择页处理: {e}")
        print("当前URL:", driver.current_url)


async def open_persistent_session(
    *,
    username: str | None = None,
    password: str | None = None,
    ukey_pin: str | None = None,
    page_click_delay_sec: float | None = None,
    ecp_headless: str | None = None,
    download_dir_base: str | None = None,
):
    """批量模式下的会话开场：浏览器启动 + 账号密码+UKey 登录 + 身份选择页。

    返回 robot（caller 负责后续 close）。
    下载目录先用 base；每个具体任务执行前可通过 CDP 切换到任务专属子目录。
    """
    _apply_runtime_config(
        username=username,
        password=password,
        ukey_pin=ukey_pin,
        page_click_delay_sec=page_click_delay_sec,
        ecp_headless=ecp_headless,
    )
    if not ECP_USERNAME or not ECP_PASSWORD or not UKEY_PIN:
        raise RuntimeError("账号、密码或UKey PIN 未配置")

    from ecp_robot import ECPBidRobot
    from ukey_login import UKeyClient

    # 复用登录之前只读证书列表，不靠尝试 PIN 判断可用性。
    available, _ = UKeyClient().check_ukey_available()
    if not available:
        raise RuntimeError("电子钥匙不可用，请检查优泰服务和电子钥匙")
    robot = ECPBidRobot()
    try:
        logger.info("正在初始化浏览器（持久会话）...")
        await robot.init_browser(download_dir=download_dir_base)
        await robot.login(
            username=ECP_USERNAME,
            password=ECP_PASSWORD,
            ukey_required=True,
            ukey_pin=UKEY_PIN,
        )
        _handle_choice_page(robot.driver, WebDriverWait(robot.driver, 30))
        logger.info("持久会话已就绪（登录+身份选择完成）")
        return robot
    except BaseException:
        # 登录或身份选择失败时，调用方还未拿到会话。
        await close_persistent_session(robot)
        raise


async def close_persistent_session(robot) -> None:
    """关闭 open_persistent_session 返回的会话。None 安全。"""
    if robot is not None:
        try:
            await robot.close()
        except Exception as e:
            logger.warning("关闭持久会话时异常: %s", e)


async def ukey_login_test(
    project_code: str | None = None,
    subbid_name: str | None = None,
    lot_code: str | None = None,
    username: str | None = None,
    password: str | None = None,
    ukey_pin: str | None = None,
    page_click_delay_sec: float | None = None,
    settlement_user_name: str | None = None,
    settlement_mobile: str | None = None,
    settlement_org_addr: str | None = None,
    settlement_zip: str | None = None,
    settlement_tel: str | None = None,
    settlement_email: str | None = None,
    ecp_headless: str | None = None,
    download_dir: str | None = None,
    popup_batch_max: int | None = None,
    expected_package_count: int | None = None,
    robot=None,
):
    """执行一个分标下载任务。

    robot 参数语义（会话复用）:
        None   — 自建浏览器会话：init + 账号密码+UKey 登录 + 身份选择页 +
                 步骤2~步骤16 下载，完成后自动 close。用于单次调用 / 调试 / 首个任务。
        非空   — 复用外部持久会话：跳过 init + 登录 + 身份选择，直接从
                 "步骤2：打开项目搜索页" 起执行；执行完毕 不 关闭浏览器，
                 留给 caller 处理（配合 open_persistent_session / close_persistent_session）。
    """
    print("=== UKey 登录 + 标书项目获取与结算流程测试 ===")
    downloaded_files_info = []

    _apply_runtime_config(
        project_code=project_code,
        subbid_name=subbid_name,
        lot_code=lot_code,
        username=username,
        password=password,
        ukey_pin=ukey_pin,
        page_click_delay_sec=page_click_delay_sec,
        settlement_user_name=settlement_user_name,
        settlement_mobile=settlement_mobile,
        settlement_org_addr=settlement_org_addr,
        settlement_zip=settlement_zip,
        settlement_tel=settlement_tel,
        settlement_email=settlement_email,
        ecp_headless=ecp_headless,
        popup_batch_max=popup_batch_max,
    )

    # expected_package_count 仅用于日志对比（服务端已决定以实际下载数回传）
    _expected_pkg = int(expected_package_count or 0)
    if _expected_pkg > 0:
        print(f"任务期望分包数 (来自服务端 NoticeLot.package_count): {_expected_pkg}")

    if not ECP_USERNAME or not ECP_PASSWORD or not UKEY_PIN:
        return {
            "success": False,
            "message": "账号、密码或UKey PIN 未配置",
            "downloaded_files": [],
            "error": "missing_credentials",
        }
    if not TEST_PROJECT_CODE or not TARGET_SUBBID_NAME:
        return {
            "success": False,
            "message": "项目编号或分标名称未配置",
            "downloaded_files": [],
            "error": "missing_task_params",
        }

    # 会话归属：自有会话在 finally 中关闭；外部注入会话由 caller 负责
    owned_robot = robot is None

    try:
        if owned_robot:
            from ecp_robot import ECPBidRobot

            robot = ECPBidRobot()
            logger.info("正在初始化浏览器...")
            await robot.init_browser(download_dir=download_dir)

            driver = robot.driver
            print(f"尝试登录账号: {ECP_USERNAME}")
            result = await robot.login(
                username=ECP_USERNAME,
                password=ECP_PASSWORD,
                ukey_required=True,
                ukey_pin=UKEY_PIN,
            )
            print("登录结果:", result)

            wait = WebDriverWait(driver, 30)
            _handle_choice_page(driver, wait)
        else:
            # 复用外部会话：直接拿 driver/wait，按需切换下载目录
            driver = robot.driver
            wait = WebDriverWait(driver, 30)
            if download_dir:
                try:
                    driver.execute_cdp_cmd(
                        "Browser.setDownloadBehavior",
                        {
                            "behavior": "allow",
                            "downloadPath": download_dir,
                            "eventsEnabled": True,
                        },
                    )
                    logger.info("已切换本任务下载目录: %s", download_dir)
                except Exception as e:
                    logger.warning("CDP 切换下载目录失败 type=%s", type(e).__name__)
                    return {"success": False, "message": "无法切换分标下载目录", "downloaded_files": []}
            print(f"[会话复用] 跳过登录与身份选择，直接进入项目搜索页")

        # ── 步骤2：在当前窗口地址栏直接打开项目搜索页 ──
        print("正在打开标书购买页面...")
        opened = False
        for attempt in range(1, 4):
            driver.get(BIDFILE_PJT_SEL)
            try:
                WebDriverWait(driver, 12).until(
                    lambda d: "bidfile-pjt-sel" in d.current_url
                    or d.find_elements(By.CSS_SELECTOR, "input[name='purprjCode']")
                )
                opened = True
                break
            except TimeoutException:
                print(f"  第{attempt}次打开未到目标页，当前URL: {driver.current_url}")
                time.sleep(1)

        if not opened:
            raise TimeoutException(
                f"无法进入标书购买页面，当前URL: {driver.current_url}"
            )

        print_current_url(driver)

        # ── 步骤3：输入采购项目编号并搜索 ──
        print(f"输入采购项目编号: {TEST_PROJECT_CODE}")
        # SPA 页面可能重渲染导致 StaleElement，重试几次
        for _attempt in range(3):
            try:
                code_input = wait.until(
                    EC.presence_of_element_located(
                        (By.CSS_SELECTOR, "input[name='purprjCode']")
                    )
                )
                code_input.clear()
                code_input.send_keys(TEST_PROJECT_CODE)
                break
            except StaleElementReferenceException:
                logger.debug("输入框 StaleElement，重试...")
                time.sleep(1)
        else:
            raise RuntimeError("输入采购项目编号失败：多次 StaleElement")
        time.sleep(PAGE_CLICK_DELAY_SEC)

        print("点击查询按钮...")
        search_btn = wait.until(
            EC.element_to_be_clickable(
                (By.CSS_SELECTOR, "dx-button#search")
            )
        )
        click_and_delay(driver, search_btn)
        print("已点击查询")
        print_current_url(driver)

        # 检查是否搜索到项目（等待单选框出现）
        try:
            WebDriverWait(driver, 10).until(
                EC.presence_of_element_located(
                    (By.CSS_SELECTOR, "input.radio[type='radio']")
                )
            )
        except TimeoutException:
            print("招标列表中查不到项目，下载过程结束")
            return {
                "success": False,
                "message": "招标列表中查不到项目",
                "downloaded_files": [],
                "error": "project_not_found",
            }

        # ── 步骤4：选中项目单选框，点击"获取" ──
        print("选择项目...")
        radio = wait.until(
            EC.element_to_be_clickable(
                (By.CSS_SELECTOR, "input.radio[type='radio']")
            )
        )
        click_and_delay(driver, radio)
        print("已选中项目")

        print("点击获取按钮...")
        fetch_btn = wait.until(
            EC.element_to_be_clickable(
                (By.XPATH, "//dx-button[@text='获取']")
            )
        )
        click_and_delay(driver, fetch_btn)
        print("已点击获取")

        # 检查是否有 BOSP 弹框提示（表示无文件可下载）
        try:
            WebDriverWait(driver, 3).until(
                EC.presence_of_element_located(
                    (By.CSS_SELECTOR, "div.dx-dialog-message")
                )
            )
            dialog_msg = driver.find_element(By.CSS_SELECTOR, "div.dx-dialog-message").text
            if "BOSP" in dialog_msg or "bosp.sgm.sgcc.com.cn" in dialog_msg:
                print(f"检测到BOSP弹框提示: {dialog_msg}")
                print("本次下载过程已结束，无对应文件可下载")
                # 点击确认关闭弹框
                try:
                    confirm_btn = driver.find_element(By.CSS_SELECTOR, "div.dx-dialog-button")
                    confirm_btn.click()
                    time.sleep(0.5)
                except Exception:
                    pass
                return {
                    "success": False,
                    "message": "该标书需从BOSP系统获取，当前不支持自动下载",
                    "downloaded_files": [],
                    "error": "bosp_required",
                }
        except TimeoutException:
            pass

        # ── 步骤5：等待跳转到分包下载页 ──
        print("等待跳转到分包下载页...")
        try:
            WebDriverWait(driver, 30).until(lambda d: "choose-bid-doc" in d.current_url)
        except TimeoutException:
            print(f"等待分包下载页超时，当前URL: {driver.current_url}")
            return {
                "success": False,
                "message": "点击获取后未跳转到分包下载页",
                "downloaded_files": [],
                "error": "choose_bid_doc_timeout",
            }
        print_current_url(driver)

        print_separator("分标选择与获取")

        # 1) 每页 100 条
        set_page_size_100(driver, wait)

        # 等待树形控件渲染完成
        try:
            WebDriverWait(driver, 15).until(
                EC.presence_of_element_located((By.CSS_SELECTOR, ".dx-treeview-node"))
            )
        except TimeoutException:
            print("等待树形控件超时，继续尝试...")
        time.sleep(1)

        # 2) 选择分标名称
        select_tree_item(driver, TARGET_SUBBID_NAME)
        time.sleep(1)

        # 3 + 4) 全选
        selected_count = click_grid_select_all(driver)
        if selected_count <= 0:
            return {
                "success": False,
                "message": "分标选择页全选未生效，无法获取招标文件",
                "downloaded_files": [],
                "error": "select_all_failed",
            }

        # 5) 点击 获取招标文件
        click_button_by_text(driver, wait, "获取招标文件")
        print("已点击 获取招标文件")

        # 6) 弹框确认（若出现）
        confirm_appeared = False
        try:
            popup_confirm = WebDriverWait(driver, 8).until(
                EC.element_to_be_clickable(
                    (
                        By.XPATH,
                        "//div[contains(@class,'dx-overlay-content') and .//div[normalize-space()='提示']]"
                        "//span[contains(@class,'dx-button-text') and normalize-space()='确认']/ancestor::*[@role='button'][1]",
                    )
                )
            )
            click_and_delay(driver, popup_confirm)
            confirm_appeared = True
            print("检测到提示弹框，已点击确认")
        except TimeoutException:
            print("未出现提示弹框——可能获取未生效（未选中行或已获取过）")

        # 7) 点击 查看获取情况
        try:
            click_button_by_text(driver, wait, "查看获取情况")
            print("已点击 查看获取情况")
        except TimeoutException:
            print("未找到'查看获取情况'按钮，可能获取操作未生效")
            return {
                "success": False,
                "message": "未找到'查看获取情况'按钮，获取操作可能未生效",
                "downloaded_files": [],
                "error": "view_acquire_btn_missing",
            }
        print_current_url(driver)

        # 等待进入获取情况新页面
        try:
            WebDriverWait(driver, 20).until(
                EC.presence_of_element_located(
                    (
                        By.XPATH,
                        "//td[contains(@aria-label,'分标名称')]",
                    )
                )
            )
        except TimeoutException:
            print(f"等待获取情况页面超时，当前URL: {driver.current_url}")
            return {
                "success": False,
                "message": "获取情况页面加载超时",
                "downloaded_files": [],
                "error": "acquire_page_timeout",
            }
        time.sleep(1)
        print("已进入获取情况页面")
        print_current_url(driver)

        print_separator("获取总览页选择与结算")

        # 获取总览页：检查总页数，只有1页则跳过设置每页100条
        try:
            info_el = driver.find_element(By.CSS_SELECTOR, "div.dx-info")
            info_text = info_el.text or ""
            # 匹配 "共1页" 或 "共 1 页"
            m = re.search(r'共\s*(\d+)\s*页', info_text)
            if m and int(m.group(1)) <= 1:
                print(f"总览页仅 {m.group(1)} 页，跳过设置每页100条")
            else:
                set_page_size_100(driver, wait)
        except Exception:
            set_page_size_100(driver, wait)

        time.sleep(1)

        # 移除过期条目
        remove_expired_items(driver, wait)

        # 8) 检查总览页是否真的无数据（从 dx-info 文本判断总条数）
        total_count = -1
        try:
            info_el = driver.find_element(By.CSS_SELECTOR, "div.dx-info")
            info_text = info_el.text or ""
            m = re.search(r'总计\s*(\d+)\s*条', info_text)
            if m:
                total_count = int(m.group(1))
        except Exception:
            pass
        if total_count == 0:
            print("总览页无数据（当前页面暂时没有数据），判定为已结算过，直接进入付款记录页")
            driver.get(PAY_RECORD_URL)
            try:
                WebDriverWait(driver, 8).until(
                    EC.presence_of_element_located(
                        (By.CSS_SELECTOR, "input[name='purprjCode']")
                    )
                )
            except TimeoutException:
                print("等待付款记录页加载超时")
                return {
                    "success": False,
                    "message": "付款记录页加载超时",
                    "downloaded_files": [],
                    "error": "pay_record_timeout",
                }
            print_current_url(driver)
        else:
            # 8) 在获取文件总览页按 分标名称 + 采购项目编号 双条件勾选多行
            selected_by_name = select_rows_by_multi_column(driver, [
                ("分标名称", TARGET_SUBBID_NAME),
                ("采购项目编号", TEST_PROJECT_CODE),
            ])
            print(f"按双条件勾选行数: {selected_by_name}")

            if selected_by_name <= 0:
                # 未命中：可能是获取未生效、页面数据未刷新、或确实已结算过
                # 检查表格是否有任何数据行
                all_data_rows = driver.find_elements(By.CSS_SELECTOR, "tr.dx-data-row")
                # 有数据但未匹配到当前项目——可能已结算过，跳到付款记录页
                print(f"总览页有 {len(all_data_rows)} 行数据但未匹配当前项目，判定为已结算过，直接进入付款记录页")
                driver.get(PAY_RECORD_URL)
                try:
                    WebDriverWait(driver, 8).until(
                        EC.presence_of_element_located(
                            (By.CSS_SELECTOR, "input[name='purprjCode']")
                        )
                    )
                except TimeoutException:
                    print("等待付款记录页加载超时")
                    return {
                        "success": False,
                        "message": "付款记录页加载超时",
                        "downloaded_files": [],
                        "error": "pay_record_timeout",
                    }
                print_current_url(driver)
            else:
                # 9) 点击 结算
                handles_before_settle = set(driver.window_handles)
                click_button_by_text(driver, wait, "结算")
                print("已点击 结算")
                print_current_url(driver)

                # 结算后如果打开新窗口，切换到新窗口
                try:
                    WebDriverWait(driver, 8).until(
                        lambda d: len(d.window_handles) > len(handles_before_settle)
                    )
                    new_handles = [h for h in driver.window_handles if h not in handles_before_settle]
                    if new_handles:
                        driver.switch_to.window(new_handles[-1])
                        print("结算后已切换到新窗口")
                except Exception:
                    pass

                print_separator("填写结算信息")

                # 10/11) 结算后可能进入联系人表单，或直接进入 PIN 确认
                stage = detect_settlement_stage(driver, timeout_sec=8)
                if stage == "form":
                    print("已进入联系人表单页面")
                    for field_name, field_value in SETTLEMENT_FORM_DATA.items():
                        fill_input_by_name(driver, field_name, field_value)

                    click_button_by_text(driver, wait, "确认")
                    print("已点击 确认")
                    print_current_url(driver)
                else:
                    print("未进入联系人表单，直接进入 PIN 确认阶段")

                print_separator("PIN 码与获取确认")

                # 12) 在弹出对话框中输入 PIN 码并点击确定
                pin_input = WebDriverWait(driver, 20).until(
                    EC.presence_of_element_located(
                        (By.CSS_SELECTOR, "input.pin[type='password']")
                    )
                )
                pin_input.clear()
                pin_input.send_keys(UKEY_PIN)
                print(f"已输入 PIN 码")
                time.sleep(0.5)

                sure_btn = WebDriverWait(driver, 10).until(
                    EC.element_to_be_clickable(
                        (By.CSS_SELECTOR, "button.sure")
                    )
                )
                # 按钮初始可能 disabled，等其变为可用
                for _ in range(20):
                    if sure_btn.get_attribute("disabled") is None:
                        break
                    time.sleep(PAGE_CLICK_DELAY_SEC)
                    sure_btn = driver.find_element(By.CSS_SELECTOR, "button.sure")
                click_and_delay(driver, sure_btn)
                print("已点击 确定")
                print_current_url(driver)

                # 13) 获取成功页 → 进入"查看获取记录详情/下载"页面
                goto_download_record_page(driver, wait, timeout_sec=40)
                print_current_url(driver)

        print_separator("招标文件下载")

        # 14) 下载页：输入采购项目编号并查询
        try:
            dl_code_input = WebDriverWait(driver, 20).until(
                EC.presence_of_element_located(
                    (By.CSS_SELECTOR, "input[name='purprjCode']")
                )
            )
        except TimeoutException:
            print(f"下载页未找到项目编号输入框，当前URL: {driver.current_url}")
            return {
                "success": False,
                "message": "下载页未找到项目编号输入框",
                "downloaded_files": [],
                "error": "download_page_input_missing",
            }
        dl_code_input.clear()
        dl_code_input.send_keys(TEST_PROJECT_CODE)
        print(f"已输入采购项目编号: {TEST_PROJECT_CODE}")
        time.sleep(0.5)

        click_button_by_text(driver, wait, "查询")
        print("已点击 查询")
        print_current_url(driver)

        # 验证查询是否有结果
        try:
            WebDriverWait(driver, 10).until(
                EC.presence_of_element_located(
                    (By.XPATH, f"//tr[contains(normalize-space(.), '{TEST_PROJECT_CODE}')]")
                )
            )
        except TimeoutException:
            print("下载页查询后未找到项目记录")
            return {
                "success": False,
                "message": "下载页查询后未找到项目记录",
                "downloaded_files": [],
                "error": "download_query_no_result",
            }
        # 结算完到此处通常不到 10 秒，付款记录的分标数据在服务端存在同步延迟。
        # 等待 5 秒后再定位并点击项目链接，让服务端有时间把刚结算的分标落库。
        # 注意：等待必须在"定位链接"之前 — 期间 DevExtreme 表格可能重绘，
        # 若先抓元素再 sleep，抓到的 WebElement 会变成 stale（StaleElementReferenceException）。
        print("点开项目链接前等待 5 秒（等待付款记录数据同步）")
        time.sleep(5)

        # 15) 点击"采购项目名称"链接，进入下载弹框（等待完成后才定位，避免 stale）
        try:
            project_link = WebDriverWait(driver, 20).until(
                EC.element_to_be_clickable(
                    (
                        By.XPATH,
                        f"//tr[contains(normalize-space(.), '{TEST_PROJECT_CODE}')]//a"
                        f" | //a[contains(normalize-space(.), '国网') and contains(normalize-space(.), '公开招标采购')]"
                    )
                )
            )
        except TimeoutException:
            print("未找到采购项目名称链接")
            return {
                "success": False,
                "message": "下载页未找到采购项目名称链接",
                "downloaded_files": [],
                "error": "project_link_missing",
            }

        # 点击前做一次 stale 兜底重试：若因最后一次 DOM 重绘导致 stale，重新定位一次
        try:
            click_and_delay(driver, project_link)
        except StaleElementReferenceException:
            print("项目链接 stale，重新定位后重试")
            project_link = WebDriverWait(driver, 10).until(
                EC.element_to_be_clickable(
                    (
                        By.XPATH,
                        f"//tr[contains(normalize-space(.), '{TEST_PROJECT_CODE}')]//a"
                        f" | //a[contains(normalize-space(.), '国网') and contains(normalize-space(.), '公开招标采购')]"
                    )
                )
            )
            click_and_delay(driver, project_link)
        print("已点击 采购项目名称 链接")

        # 16) 弹框内下载招标文件：翻页遍历 + 分批（每批 ≤ POPUP_BATCH_MAX）
        # 调整（2026-01）：
        #   • 去掉 subbidName 搜索 —— 直接在列表里翻页找匹配目标分标名称的行；
        #   • 每次最多勾选 POPUP_BATCH_MAX 个分包（站点单次下载 >20 常直接失败）；
        #   • 单页内分批时不翻页（当前页所有匹配处理完后才翻到下一页）；
        #   • 分批间清空勾选（页面不会刷新，上一批勾选会遗留）；
        #   • 回传时携带已下载分包数，供服务端显示。
        popup = WebDriverWait(driver, 20).until(
            EC.presence_of_element_located(
                (
                    By.XPATH,
                    "//div[contains(@class,'dx-overlay-content') and .//input[@name='subbidName']]"
                )
            )
        )

        # 弹框 overlay 的 XPath 锚（同一 overlay-content，有 subbidName 输入框）
        # 用全局 XPath 而非 popup 句柄，避免 DevExtreme 重建子树后 popup 作用域失效
        popup_xpath = (
            "//div[contains(@class,'dx-overlay-content')]"
            "[.//input[@name='subbidName']]"
        )

        def _wait_popup_grid_ready(timeout: int = 15) -> bool:
            """等弹框内 DevExtreme 网格渲染就绪：出现至少一行数据行，或出现"无数据"提示。"""
            try:
                WebDriverWait(driver, timeout).until(
                    lambda d: (
                        len(d.find_elements(
                            By.XPATH, popup_xpath + "//tr[contains(@class,'dx-data-row')]"
                        )) > 0
                        or len(d.find_elements(
                            By.XPATH, popup_xpath + "//*[contains(@class,'dx-datagrid-nodata')]"
                        )) > 0
                    )
                )
                return True
            except TimeoutException:
                return False

        # 切换为每页 100 条，减少翻页次数（一页 matches 越多越易被 20/批 消化）
        try:
            page_size_100 = WebDriverWait(popup, 5).until(
                lambda p: p.find_element(By.CSS_SELECTOR, "div.dx-page-size[aria-label='Display 100 items on page']")
            )
            click_and_delay(driver, page_size_100)
            print("弹框内已切换为每页100条")
            if not _wait_popup_grid_ready(timeout=15):
                print("弹框内切换分页后等待网格就绪超时，继续尝试")
        except TimeoutException:
            print("弹框内未找到100条/页按钮,使用默认分页")

        # —— 行定位与身份 ——
        def _get_popup_rows():
            return driver.find_elements(
                By.XPATH, popup_xpath + "//tr[contains(@class,'dx-data-row')]"
            )

        def _row_subbid_name(row) -> str:
            """从一行里提取分标名称（通过 aria-label 的"值"字段）。"""
            try:
                cells = row.find_elements(By.CSS_SELECTOR, "td[aria-label]")
                for cell in cells:
                    label = cell.get_attribute("aria-label") or ""
                    if label.startswith("列 分标名称,") and "值 " in label:
                        return label.split("值 ", 1)[1].strip()
            except Exception:
                pass
            return ""

        def _row_identifier(row) -> str:
            """为一行生成稳定的字符串标识（aria-label 全量拼接），用于跨批次去重。"""
            try:
                cells = row.find_elements(By.CSS_SELECTOR, "td[aria-label]")
                return "|".join((c.get_attribute("aria-label") or "").strip() for c in cells)
            except Exception:
                return ""

        # —— 翻页工具（基于 .dx-pages / .dx-next-button / .dx-info）——
        def _read_pager_info():
            """读 .dx-info 返回 (current_page, total_pages, total_records)；读失败返 (1,1,0)"""
            try:
                info_el = driver.find_element(
                    By.XPATH, popup_xpath + "//div[contains(@class,'dx-info')]"
                )
                text = (info_el.text or "").strip()
                m = re.search(r"第\s*(\d+)\s*页.*?共\s*(\d+)\s*页.*?(\d+)", text)
                if m:
                    return int(m.group(1)), int(m.group(2)), int(m.group(3))
            except Exception:
                pass
            return 1, 1, 0

        def _popup_has_next_page() -> bool:
            try:
                next_btn = driver.find_element(
                    By.XPATH, popup_xpath + "//div[contains(@class,'dx-next-button')]"
                )
                cls = next_btn.get_attribute("class") or ""
                return "dx-button-disable" not in cls
            except Exception:
                return False

        def _popup_goto_next_page() -> bool:
            try:
                next_btn = driver.find_element(
                    By.XPATH, popup_xpath + "//div[contains(@class,'dx-next-button')]"
                )
            except Exception:
                return False
            click_and_delay(driver, next_btn)
            _wait_popup_grid_ready(timeout=15)
            time.sleep(0.3)
            return True

        # —— 清空当前页勾选（批次间必用）——
        def _count_selected_rows() -> int:
            try:
                return len(driver.find_elements(
                    By.XPATH,
                    popup_xpath + "//tr[contains(@class,'dx-selection')]"
                ))
            except Exception:
                return -1

        def _uncheck_all_in_popup_page() -> bool:
            """清空当前页勾选。返回是否成功清空为 0。

            ⚠ DevExtreme header checkbox 行为：
              · unchecked       —click→ 全选（错误方向）
              · indeterminate   —click→ 全选（错误方向）← 此前 bug：误将残留勾选变全选
              · checked (全选)   —click→ 清空 ✓
            所以兜底 header 点击的正确做法是：
              · indeterminate → 先点一下变 checked，再点一下变 unchecked（双击）
              · checked       → 单击变 unchecked
              · unchecked     → 什么也别做
            """
            # 策略 1：逐行 uncheck（循环重试最多 3 次应对 DevExtreme 重渲）
            for attempt in range(1, 4):
                selected_rows = driver.find_elements(
                    By.XPATH,
                    popup_xpath + "//tr[contains(@class,'dx-selection')]",
                )
                if not selected_rows:
                    time.sleep(0.2)
                    return True
                for row in selected_rows:
                    try:
                        _ensure_row_unchecked(driver, row)
                    except Exception:
                        pass
                time.sleep(0.3)

            # 策略 2：逐行没清干净 → 通过 header checkbox 兜底（按状态分支）
            try:
                header_cb = driver.find_element(
                    By.XPATH,
                    popup_xpath + "//tr[contains(@class,'dx-header-row')]//div[contains(@class,'dx-checkbox')][1]",
                )
                cls = header_cb.get_attribute("class") or ""
                if "dx-checkbox-indeterminate" in cls:
                    # indeterminate → 全选（1 次）→ 清空（2 次）
                    safe_click(driver, header_cb)
                    time.sleep(0.3)
                    safe_click(driver, header_cb)
                    logger.info("header checkbox 双击复位 (indeterminate→checked→unchecked)")
                elif "dx-checkbox-checked" in cls:
                    safe_click(driver, header_cb)
                    logger.info("header checkbox 单击复位 (checked→unchecked)")
                time.sleep(0.3)
            except Exception as e:
                logger.warning("header checkbox 兜底失败: %s", e)

            # 最终验证
            remain = _count_selected_rows()
            if remain == 0:
                return True
            logger.error("清选后仍有 %d 行保持勾选状态，下一批可能被污染", remain)
            return False

        # —— 下载目录 + 新文件快照（基于 mtime）——
        actual_download_dir = download_dir or getattr(robot, "download_dir", None) or os.path.join(os.getcwd(), "download")
        logger.info("下载目录: %s", actual_download_dir)

        # 非业务文件扩展名：临时文件 + HTML 错误页（站点返回非文件响应时 Chrome 会保存页面）
        _SKIP_EXTS = (".crdownload", ".tmp", ".htm", ".html")

        def _list_done_files_since(ts: float) -> list:
            """列出目录里 mtime>=ts-2 且非临时/HTML 的业务文件（单批次新增文件用）。"""
            if not os.path.isdir(actual_download_dir):
                return []
            all_files = [
                f for f in glob.glob(os.path.join(actual_download_dir, "*"))
                if os.path.isfile(f)
            ]
            # ts - 2: 容忍跨进程/文件系统时钟抖动
            return [
                f for f in all_files
                if not f.lower().endswith(_SKIP_EXTS) and os.path.getmtime(f) >= ts - 2
            ]

        def _list_html_files_since(ts: float) -> list:
            """列出目录里 mtime>=ts-2 的 HTML 文件（用于识别站点错误页下载响应）。"""
            if not os.path.isdir(actual_download_dir):
                return []
            html_files = []
            for pattern in ("*.htm", "*.html"):
                for f in glob.glob(os.path.join(actual_download_dir, pattern)):
                    if not os.path.isfile(f):
                        continue
                    try:
                        if os.path.getmtime(f) >= ts - 2:
                            html_files.append(f)
                    except OSError:
                        continue
            return html_files

        def _snapshot_crdownload_state() -> dict[str, tuple[int, float]]:
            """抓取当前 *.crdownload 的尺寸/mtime 快照，用于判断是否出现新下载活动。"""
            snap: dict[str, tuple[int, float]] = {}
            if not os.path.isdir(actual_download_dir):
                return snap
            for f in glob.glob(os.path.join(actual_download_dir, "*.crdownload")):
                if not os.path.isfile(f):
                    continue
                try:
                    snap[f] = (os.path.getsize(f), os.path.getmtime(f))
                except OSError:
                    continue
            return snap

        def _cleanup_html_garbage() -> int:
            """主动清理下载目录里的 *.htm / *.html 错误页，返回清理数量。

            站点偶发以 text/html 响应下载请求，Chrome 将其保存为 downloads.htm / *.html。
            这些不是业务文件，留在目录里只会干扰日志和用户观感，主动删掉。
            """
            cleaned = 0
            if not os.path.isdir(actual_download_dir):
                return 0
            for pattern in ("*.htm", "*.html"):
                for f in glob.glob(os.path.join(actual_download_dir, pattern)):
                    if not os.path.isfile(f):
                        continue
                    try:
                        size = os.path.getsize(f)
                        os.remove(f)
                        logger.info(
                            "已清理异常 HTML 文件: %s (%d bytes)",
                            os.path.basename(f), size,
                        )
                        cleaned += 1
                    except Exception as e:
                        logger.warning("清理 HTML 失败 %s: %s", f, e)
            return cleaned

        # —— 单批次：勾选 → 点下载 → 等 .crdownload 起落 → 返回新增文件 ——
        def _click_download_and_wait(batch_rows, batch_idx: int):
            """单批次执行。返回 (ok: bool, err: str, new_files: list, selected: int)"""
            # 预清 HTML 垃圾：避免上轮残留干扰新批次
            _cleanup_html_garbage()

            selected = 0
            for row in batch_rows:
                try:
                    checkbox = row.find_element(
                        By.CSS_SELECTOR, "div.dx-select-checkbox.dx-checkbox"
                    )
                    cls = checkbox.get_attribute("class") or ""
                    if "dx-checkbox-checked" not in cls:
                        safe_click(driver, checkbox)
                        time.sleep(0.2)
                    selected += 1
                except Exception as e:
                    logger.warning("批次 %d 勾选行失败: %s", batch_idx, e)
            if selected == 0:
                return False, "无法勾选任何行", [], 0
            print(f"  批次 {batch_idx}: 已勾选 {selected} 行")
            time.sleep(PAGE_CLICK_DELAY_SEC)

            # ⚠ 关键校验：点击下载前先核对 DOM 实际勾选数
            # 防止"残留勾选 + 新勾选"导致实际下载数远大于 selected 的灾难
            dom_selected = _count_selected_rows()
            if dom_selected > 0 and dom_selected != selected:
                logger.warning(
                    "批次 %d 勾选数不一致: 代码计数=%d, DOM 实际=%d",
                    batch_idx, selected, dom_selected,
                )
                if dom_selected > POPUP_BATCH_MAX:
                    # DOM 里勾选超过单批上限 → 拒绝点击下载，避免全选灾难
                    return (
                        False,
                        f"DOM 勾选数 {dom_selected} 超过批次上限 {POPUP_BATCH_MAX}，"
                        f"疑似上一批残留污染，中止本批",
                        [], selected,
                    )
            elif dom_selected == 0:
                return False, "DOM 显示 0 行被勾选，勾选操作可能未生效", [], selected

            # 点下载按钮（用全局 XPath，避免 popup 句柄作用域失效）
            pre_crdown_state = _snapshot_crdownload_state()
            batch_start_ts = time.time()
            try:
                download_btn = WebDriverWait(driver, 15).until(
                    lambda d: d.find_element(
                        By.XPATH,
                        popup_xpath + "//dx-button[@text='下载招标文件']"
                        " | " + popup_xpath + "//span[normalize-space()='下载招标文件']/ancestor::*[@role='button'][1]"
                    )
                )
                click_and_delay(driver, download_btn)
                print(
                    f"  批次 {batch_idx}: 已点击 '下载招标文件' "
                    f"(DOM 实际勾选 {dom_selected} 行)"
                )
            except TimeoutException:
                return False, "未找到'下载招标文件'按钮", [], selected

            # 等下载启动：不再仅依赖 .crdownload（可能会晚于 60s 才出现，或瞬时起落）。
            # 判定信号：
            #   1) 出现新的 .crdownload
            #   2) 既有 .crdownload 的 size/mtime 发生变化
            #   3) 目录里出现本批业务文件
            #   4) 目录里出现本批 HTML 响应（后续会清理并转入多段等待）
            # 动态超时：行数越多，允许启动时间越长（上限 180s）。
            start_timeout_sec = min(180, max(60, selected * 6))
            start_deadline = time.time() + start_timeout_sec
            started = False
            start_signal = ""
            while time.time() < start_deadline:
                cur_crdown_state = _snapshot_crdownload_state()
                new_crdowns = [p for p in cur_crdown_state if p not in pre_crdown_state]
                changed_crdowns = [
                    p for p, state in cur_crdown_state.items()
                    if p in pre_crdown_state and state != pre_crdown_state[p]
                ]
                if new_crdowns or changed_crdowns:
                    started = True
                    start_signal = ".crdownload"
                    break

                if _list_done_files_since(batch_start_ts):
                    started = True
                    start_signal = "business"
                    break

                if _list_html_files_since(batch_start_ts):
                    started = True
                    start_signal = "html"
                    break

                time.sleep(0.5)

            if not started:
                html_cleaned = _cleanup_html_garbage()
                if html_cleaned:
                    return False, f"{start_timeout_sec}s 未检测到下载活动（仅 HTML 响应）", [], selected
                return False, f"{start_timeout_sec}s 未检测到下载活动", [], selected

            if start_signal == "business":
                logger.info("批次 %d 启动判定：已出现业务文件（未观察到 .crdownload）", batch_idx)
            elif start_signal == "html":
                logger.info("批次 %d 启动判定：已出现 HTML 响应，继续等待真实 zip", batch_idx)

            # 等真实 zip 到手。支持"分段下载"（站点先下发 HTML 中转页，再下发真实 zip）：
            # 内层：等业务文件稳定 或 .crdownload 全部消失 → 清 HTML → 收口
            # 外层：若只拿到 HTML，宽限 30s 看是否有新一轮 .crdownload 出现
            # 最多总等待 total_deadline（600s）
            #
            # ⚠ 优化：ECP 会并发业务 zip + 多个 HTML 中转页下载；HTML 的 .crdownload
            # 可能被站点阻塞/重试挂很久，而业务 zip 早已到手。所以不能死等全部 .crdownload
            # 消失，而要在"业务文件出现且 BUSINESS_STABLE_SEC 秒内无变化 + 无新 .crdownload
            # 起落"时立即退出，把剩余 .crdownload 视为干扰由 _cleanup_html_garbage 兜底。
            BUSINESS_STABLE_SEC = 5
            POLL_SEC = 1
            total_deadline = time.time() + 600
            new_files: list = []
            segment = 0
            while time.time() < total_deadline:
                segment += 1
                business_since: float | None = None
                last_crdown_snap: tuple = ()
                last_business_count = -1
                timed_out = False
                early_exit = False
                # 等本段收口：.crdownload 全消失 OR 业务文件稳定超过窗口
                while True:
                    if time.time() >= total_deadline:
                        timed_out = True
                        break
                    crdowns = tuple(sorted(
                        glob.glob(os.path.join(actual_download_dir, "*.crdownload"))
                    ))
                    business = _list_done_files_since(batch_start_ts)

                    if not crdowns:
                        new_files = business
                        break

                    if business:
                        # .crdownload 集合或业务文件数变化 → 重置稳定计时
                        if (
                            business_since is None
                            or crdowns != last_crdown_snap
                            or len(business) != last_business_count
                        ):
                            business_since = time.time()
                            last_crdown_snap = crdowns
                            last_business_count = len(business)
                        elif time.time() - business_since >= BUSINESS_STABLE_SEC:
                            logger.info(
                                "批次 %d 段 %d 业务文件已稳定 %ds，跳过 %d 个残留 .crdownload",
                                batch_idx, segment, BUSINESS_STABLE_SEC, len(crdowns),
                            )
                            new_files = business
                            early_exit = True
                            break
                    time.sleep(POLL_SEC)

                if timed_out:
                    logger.warning(
                        "批次 %d 段 %d 下载超时（总超限）", batch_idx, segment,
                    )
                    break

                html_cleaned = _cleanup_html_garbage()
                if html_cleaned:
                    logger.info(
                        "批次 %d 段 %d 产生 %d 个 HTML 文件（已清理）",
                        batch_idx, segment, html_cleaned,
                    )
                # early_exit 时 new_files 已填；否则重新扫一次
                if not new_files:
                    new_files = _list_done_files_since(batch_start_ts)
                if new_files:
                    logger.info(
                        "批次 %d 段 %d 获得业务文件 %d 个",
                        batch_idx, segment, len(new_files),
                    )
                    break  # ★ 真正成功，退出多段循环

                # 本段只有 HTML（或什么也没有）：等 30s 宽限期看是否有新一轮 .crdownload
                logger.info(
                    "批次 %d 段 %d 无业务文件，宽限 30s 等待后续真实下载...",
                    batch_idx, segment,
                )
                grace_deadline = min(time.time() + 30, total_deadline)
                saw_new = False
                while time.time() < grace_deadline:
                    if glob.glob(os.path.join(actual_download_dir, "*.crdownload")):
                        saw_new = True
                        break
                    time.sleep(1)
                if not saw_new:
                    # 宽限期无新活动 → 彻底失败（进入外层 retry / best-effort）
                    if html_cleaned:
                        return False, "仅产生 HTML 错误页，无 zip 下载", [], selected
                    return False, "完成但无新文件", [], selected
                # 有新一轮 .crdownload → 回外层继续等

            if not new_files:
                _cleanup_html_garbage()
                return False, "10 分钟总超时未获得 zip", [], selected

            # 重命名：加 _<lot_code>_<batch_idx> 后缀避免 Chrome (1)(2) 命名歧义
            safe_lot = _sanitize_filename_component(TARGET_LOT_CODE) if TARGET_LOT_CODE else ""
            tag = f"_{safe_lot}_{batch_idx}" if safe_lot else f"_batch{batch_idx}"
            renamed = []
            for f in new_files:
                try:
                    p = Path(f)
                    stem, suffix = p.stem, p.suffix
                    if not stem.endswith(tag):
                        new_path = p.with_name(f"{stem}{tag}{suffix}")
                        if not new_path.exists():
                            p.rename(new_path)
                            logger.info("  已重命名: %s → %s", p.name, new_path.name)
                            f = str(new_path)
                except Exception as e:
                    logger.warning("附加批次后缀失败: %s", e)
                renamed.append(f)
            return True, "", renamed, selected

        # ─────────── 主循环：外层翻页 × 内层分批 ───────────
        print_separator("开始翻页 + 分批下载")
        print(f"分批上限 POPUP_BATCH_MAX = {POPUP_BATCH_MAX}, 目标分标 = {TARGET_SUBBID_NAME}")
        downloaded_count = 0
        failed_batches: list[tuple[int, str]] = []
        batch_idx_global = 0

        _wait_popup_grid_ready(timeout=15)
        time.sleep(0.3)

        while True:
            cur_p, total_p, total_r = _read_pager_info()
            rows_all = _get_popup_rows()
            matches_on_page = [r for r in rows_all if _row_subbid_name(r) == TARGET_SUBBID_NAME]
            print(
                f"第 {cur_p}/{total_p} 页（总计 {total_r} 条）：共 {len(rows_all)} 行，"
                f"匹配 {len(matches_on_page)} 行"
            )

            # —— 内层：当前页按 POPUP_BATCH_MAX 拆批；批次间不翻页 ——
            processed_ids: set[str] = set()
            batch_in_page = 0
            while True:
                # 每次从 DOM 重新取行（应对 DevExtreme 可能的重渲染 / stale 元素）
                fresh_rows = _get_popup_rows()
                pending = [
                    r for r in fresh_rows
                    if _row_subbid_name(r) == TARGET_SUBBID_NAME
                    and _row_identifier(r) not in processed_ids
                ]
                if not pending:
                    break
                batch_in_page += 1
                batch_idx_global += 1
                # 第 2 批起：先清空上一批勾选（页面不刷新）
                if batch_in_page > 1:
                    cleared = _uncheck_all_in_popup_page()
                    if not cleared:
                        # 清选失败 → 本批极高概率会污染，跳过并记失败
                        failed_batches.append((
                            batch_idx_global,
                            "批次间清选失败，跳过以免全选污染",
                        ))
                        logger.error(
                            "批次 %d 前置清选失败，跳过本批（best-effort 继续）",
                            batch_idx_global,
                        )
                        # 重取 fresh_rows 避免 stale；pending 由外层 while 重算
                        processed_ids.update([_row_identifier(r) for r in pending[:POPUP_BATCH_MAX]])
                        continue
                batch = pending[:POPUP_BATCH_MAX]
                batch_ids = [_row_identifier(r) for r in batch]

                # 批次最多重试 1 次：第一次失败时若是"无新文件/HTML 错误页/启动超时"，
                # 清一下状态后再试一次
                ok, err, new_files, selected = _click_download_and_wait(
                    batch, batch_idx_global,
                )
                retriable = any(kw in err for kw in (
                    "完成但无新文件", "未检测到下载活动", "HTML",
                ))
                if (not ok) and retriable:
                    logger.warning(
                        "批次 %d 首次失败(%s)，清理状态后重试一次",
                        batch_idx_global, err,
                    )
                    _cleanup_html_garbage()
                    # 重试前清空当前批次的勾选（已经在 DOM 里了）
                    _uncheck_all_in_popup_page()
                    # 重新获取 batch 行对象（可能 stale）
                    fresh2 = _get_popup_rows()
                    batch2 = [
                        r for r in fresh2
                        if _row_subbid_name(r) == TARGET_SUBBID_NAME
                        and _row_identifier(r) in set(batch_ids)
                    ][:POPUP_BATCH_MAX]
                    if batch2:
                        ok, err, new_files, selected = _click_download_and_wait(
                            batch2, batch_idx_global,
                        )

                processed_ids.update(batch_ids)
                if ok:
                    downloaded_count += selected
                    for f in new_files:
                        size = os.path.getsize(f)
                        print(f"    ↳ 产出: {os.path.basename(f)} ({size} bytes)")
                        downloaded_files_info.append({
                            "name": os.path.basename(f),
                            "path": os.path.abspath(f),
                            "size": size,
                        })
                else:
                    failed_batches.append((batch_idx_global, err))
                    logger.error("批次 %d 失败: %s（best-effort 继续）", batch_idx_global, err)

            # —— 当前页处理完，尝试翻下一页 ——
            if not _popup_has_next_page():
                print("已到末页，结束翻页")
                break
            if not _popup_goto_next_page():
                print("翻下一页失败，结束翻页")
                break

        # ─────────── 汇总与返回 ───────────
        print_separator("流程完成")
        print(
            f"实际下载分包数: {downloaded_count}"
            + (f"（期望 {_expected_pkg}）" if _expected_pkg > 0 else "（服务端未提供期望值）")
        )
        if failed_batches:
            print(f"失败批次数: {len(failed_batches)}")
            for idx, err in failed_batches[:5]:
                print(f"  批次 {idx}: {err}")

        if downloaded_count == 0:
            success_flag = False
            error_code = "all_batches_failed" if failed_batches else "popup_no_matching_rows"
            message = (
                f"全部 {len(failed_batches)} 个批次失败"
                if failed_batches else
                f"下载弹框内未找到分标名称为 '{TARGET_SUBBID_NAME}' 的行"
            )
        elif failed_batches:
            success_flag = False
            error_code = "partial_success"
            first_err = failed_batches[0][1]
            message = (
                f"已下载 {downloaded_count} 个分包；失败批次 {len(failed_batches)} (首错: {first_err})"
            )
        else:
            success_flag = True
            error_code = None
            if _expected_pkg > 0:
                message = f"已下载 {downloaded_count}/{_expected_pkg} 个分包"
            else:
                message = f"已下载 {downloaded_count} 个分包"

        return {
            "success": success_flag,
            "message": message,
            "downloaded_files": downloaded_files_info,
            "downloaded_package_count": downloaded_count,
            "expected_package_count": _expected_pkg,
            "failed_batches": list(failed_batches),
            "error": error_code,
        }
        # 自动关闭浏览器，不再等待用户回车

    except Exception as e:
        logger.exception("测试失败: %s", e)
        return {
            "success": False,
            "message": "执行失败",
            "downloaded_files": downloaded_files_info,
            "error": str(e),
        }
    finally:
        # 仅关闭本函数自建的 robot；外部注入（会话复用）的由 caller 负责。
        if owned_robot and robot:
            await robot.close()
            logger.info("浏览器已关闭")


if __name__ == "__main__":
    asyncio.run(ukey_login_test())
