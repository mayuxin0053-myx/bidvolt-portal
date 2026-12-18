"""
企业微信群机器人通知（markdown_v2 格式）

配置示例 (config.toml):
    [wecom]
    enabled = true
    webhook_url = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=YOUR_KEY"
    notify_scrape      = true   # 新公告抓取通知
    notify_scan        = true   # 批量扫描通知
    notify_analyze     = true   # AI 分析通知
    notify_agent_match = true   # 代理商精确匹配通知
    # 匹配条件（列表，空列表 = 不限）
    notify_agent_match_notice_types   = ["招标"]          # notice_type_name 包含任一
    notify_agent_match_purchase_types = ["物资"]          # purchase_type 等于任一
    notify_agent_match_bidder_keywords = ["代理商", "代理"] # bidder_type 包含任一
    app_name = "招标助手"
    notice_url_prefix = "https://your-domain.com/notices"
"""

import logging
from datetime import datetime

import requests

logger = logging.getLogger(__name__)


class WeCom:
    """企业微信群机器人 Webhook 通知器（markdown_v2 格式）"""

    def __init__(self, config: dict):
        self.enabled             = config.get('enabled', False)
        self.webhook_url         = config.get('webhook_url', '')
        self.notify_scrape       = config.get('notify_scrape', True)
        self.notify_scan         = config.get('notify_scan', True)
        self.notify_analyze      = config.get('notify_analyze', True)
        self.notify_agent_match          = config.get('notify_agent_match', True)
        self.agent_match_notice_types    = config.get('notify_agent_match_notice_types', ['招标'])
        self.agent_match_purchase_types  = config.get('notify_agent_match_purchase_types', ['物资'])
        self.agent_match_bidder_keywords = config.get('notify_agent_match_bidder_keywords', ['代理'])
        self.app_name                    = config.get('app_name', '招标助手')
        self.notice_url_prefix   = config.get('notice_url_prefix', '').rstrip('/')

    # ------------------------------------------------------------------
    # 内部发送
    # ------------------------------------------------------------------

    def _send(self, content: str) -> bool:
        """发送 markdown_v2 消息到企业微信群机器人"""
        if not self.enabled:
            return False
        if not self.webhook_url:
            logger.warning('[WeCom] webhook_url 未配置，通知跳过')
            return False
        try:
            resp = requests.post(
                self.webhook_url,
                json={'msgtype': 'markdown_v2', 'markdown_v2': {'content': content}},
                timeout=10,
            )
            result = resp.json()
            if result.get('errcode') != 0:
                logger.warning('[WeCom] 发送失败: %s', result)
                return False
            return True
        except Exception as e:
            logger.warning('[WeCom] 发送异常: %s', e)
            return False

    # ------------------------------------------------------------------
    # 公开通知接口
    # ------------------------------------------------------------------

    def notify_scrape_done(self, new_notices: list):
        """新公告抓取完成通知。

        消息格式（markdown_v2 表格）：
            # 📋 招标助手 · 新公告提醒
            > 2026-03-17 11:00　共新增 3 条

            | 项目编号 | 公告名称 | 类型 | 代理机构 |
            | :--- | :--- | :---: | :--- |
            | 402602 | [...](url) | 招标 | 宁夏天鹰... |
        """
        if not self.notify_scrape or not new_notices:
            return

        n   = len(new_notices)
        now = datetime.now().strftime('%Y-%m-%d %H:%M')

        lines = [
            f'# 📋 {self.app_name} · 新公告提醒',
            f'> {now}　共新增 **{n}** 条',
            '',
            '| 类型 | 公告名称 |',
            '| :---: | :--- |',
        ]

        for notice in new_notices[:10]:
            name  = (getattr(notice, 'project_name', '') or '')[:40]
            nid   = getattr(notice, 'notice_id', '')       or ''
            ntype = (getattr(notice, 'notice_type_name', '') or '')

            if self.notice_url_prefix and nid:
                name_cell = f'[{name}]({self.notice_url_prefix}/{nid})'
            else:
                name_cell = name

            lines.append(f'| {ntype} | {name_cell} |')

        if n > 10:
            lines.append(f'')
            lines.append(f'*…共 {n} 条，仅显示前 10 条*')

        self._send('\n'.join(lines))

    def notify_scan_done(self, success: int, total: int, lot_total: int = 0,
                         failed_codes: list = None):
        """批量扫描完成通知。

        消息格式：
            # ✅ 招标助手 · 扫描完成
            | 项目 | 结果 |
            | 成功 | 3 / 3 |
            | 分标数 | 24 |
        """
        if not self.notify_scan or total == 0:
            return

        emoji = '✅' if success == total else '⚠️'
        lines = [
            f'# {emoji} {self.app_name} · 扫描完成',
            '',
            '| 项目 | 结果 |',
            '| :--- | ---: |',
            f'| 扫描成功 | **{success}** / {total} |',
        ]
        if lot_total:
            lines.append(f'| 识别分标 | **{lot_total}** 个 |')
        if failed_codes:
            fail_str = '、'.join(str(c) for c in failed_codes[:5])
            if len(failed_codes) > 5:
                fail_str += f' 等{len(failed_codes)}条'
            lines.append('')
            lines.append(f'**失败项目**：{fail_str}')

        self._send('\n'.join(lines))

    def notify_analyze_done(self, count: int):
        """AI 分析完成通知。

        消息格式：
            # 🤖 招标助手 · AI 分析完成
            本次分析 **3** 条公告的资质要求
        """
        if not self.notify_analyze or count == 0:
            return

        lines = [
            f'# 🤖 {self.app_name} · AI 分析完成',
            '',
            f'本次分析 **{count}** 条公告的资质要求',
        ]
        self._send('\n'.join(lines))

    def notify_agent_match_done(self, matches: list):
        """精确匹配公告提醒 — 招标公告 + 物资 + 含代理商投标人。

        matches: list of dict {notice: Notice, lot_count: int}
        """
        if not self.notify_agent_match or not matches:
            return

        n = len(matches)
        now = datetime.now().strftime('%Y-%m-%d %H:%M')

        lines = [
            f'# 🎯 {self.app_name} · 精确匹配提醒',
            f'> {now}　本次分析发现 **{n}** 条可投标公告，请留意查看',
            '',
            '| 类型 | 公告名称 |',
            '| :---: | :--- |',
        ]

        for m in matches[:10]:
            notice = m['notice']
            name = (getattr(notice, 'project_name', '') or '')[:40]
            nid = getattr(notice, 'notice_id', '') or ''
            ntype = getattr(notice, 'notice_type_name', '') or ''

            if self.notice_url_prefix and nid:
                name_cell = f'[{name}]({self.notice_url_prefix}/{nid})'
            else:
                name_cell = name

            lines.append(f'| {ntype} | {name_cell} |')

        if n > 10:
            lines.append('')
            lines.append(f'*…共 {n} 条，仅显示前 10 条*')

        self._send('\n'.join(lines))

    def notify_error(self, title: str, detail: str):
        """通用错误通知（可选调用）"""
        if not self.enabled:
            return
        lines = [
            f'# ❌ {self.app_name} · 错误提醒',
            '',
            f'**{title}**',
            '',
            f'```',
            detail[:300],
            f'```',
        ]
        self._send('\n'.join(lines))
