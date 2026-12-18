"""
招标文件深度解析模块（7 维度尽调）

集成自独立项目 bid-parsing，与 `app/analyzer/`（公告程序化扫描）和
`app/services/bid_analyzer.py`（公告 LLM 资质提取）并列。

主入口: 解压任务明细页「AI 分析」按钮 → `/api/parse/from-unzip/<id>`
次入口: `/parse/upload` 直接上传招标文件
"""

from app.parser.file_scanner import extract_and_scan, scan_extracted_dir, cleanup_extract_dir
from app.parser.doc_parser import parse_document
from app.parser.chapter_splitter import split_chapters, ChapterInfo
from app.parser.llm_agents import (
    run_all_agents,
    navigate_chapters,
    extract_dimension,
    TokenUsage,
)

__all__ = [
    'extract_and_scan',
    'scan_extracted_dir',
    'cleanup_extract_dir',
    'parse_document',
    'split_chapters',
    'ChapterInfo',
    'run_all_agents',
    'navigate_chapters',
    'extract_dimension',
    'TokenUsage',
]
