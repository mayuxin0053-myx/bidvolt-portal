"""
公告扫描分析模块

提供程序化扫描接口（不调 LLM），从 ZIP 中提取分标/分包结构化数据。
"""

from app.analyzer.scanner import scan_notice, scan_all_pending

__all__ = ['scan_notice', 'scan_all_pending']
