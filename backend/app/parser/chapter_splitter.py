"""
章节分割器

基于正则表达式识别招标文件章节标题，将全文 Markdown 切分为独立章节。
"""

import re
import logging
from dataclasses import dataclass

logger = logging.getLogger(__name__)


@dataclass
class ChapterInfo:
    name: str
    sequence: int
    start_pos: int       # 在全文中的字符起始位置
    end_pos: int         # 在全文中的字符结束位置
    start_page: int = 0
    end_page: int = 0
    content: str = ''
    token_count: int = 0


# 章节标题正则模式（按优先级排列）
CHAPTER_PATTERNS = [
    # Markdown 标题: ## 第一章 XXX / ## 第1章 XXX
    r'^#{1,3}\s+第[一二三四五六七八九十百千零\d]+章\s+\S.*$',
    # Markdown 标题: ## 一、XXX / ## 1、XXX
    r'^#{1,3}\s+[一二三四五六七八九十\d]+[、.．]\s*\S.*$',
    # 附录格式
    r'^#{1,3}\s+附录\s*[A-Za-z一二三四五六七八九十].*$',
    # 非 Markdown 格式的章标题（兜底）
    r'^第[一二三四五六七八九十百千零\d]+章\s+\S.*$',
]

_compiled_patterns = [re.compile(p, re.MULTILINE) for p in CHAPTER_PATTERNS]


def _estimate_page(position: int, page_positions: list[int]) -> int:
    """根据字符位置估算页码"""
    for i, pos in enumerate(page_positions):
        if position < pos:
            return max(1, i)
    return len(page_positions)


def split_chapters(full_text: str, pages: list[dict] = None) -> list[ChapterInfo]:
    """
    将全文 Markdown 按章节切分。

    Args:
        full_text: 全文 Markdown 字符串
        pages: 页信息列表 [{'page_no': int, 'content': str}]，用于估算页码

    Returns:
        list[ChapterInfo]
    """
    if not full_text or not full_text.strip():
        return [ChapterInfo(
            name='全文',
            sequence=0,
            start_pos=0,
            end_pos=len(full_text),
            content=full_text,
            token_count=len(full_text) // 2,
        )]

    # 构建页码位置映射
    page_positions = []
    if pages:
        cumulative = 0
        for p in pages:
            cumulative += len(p.get('content', ''))
            page_positions.append(cumulative)

    # 查找所有章节标题
    matches = []
    seen_positions = set()

    for pattern in _compiled_patterns:
        for m in pattern.finditer(full_text):
            pos = m.start()
            # 去重（不同模式可能匹配同一位置）
            if pos not in seen_positions:
                seen_positions.add(pos)
                title = m.group(0).lstrip('#').strip()
                # 跳过目录中的标题（通常很短且包含页码）
                if _is_toc_entry(title):
                    continue
                matches.append((pos, title))

    matches.sort(key=lambda x: x[0])

    if not matches:
        # 没有识别到章节，作为整体返回
        return [ChapterInfo(
            name='全文',
            sequence=0,
            start_pos=0,
            end_pos=len(full_text),
            content=full_text,
            token_count=len(full_text) // 2,
        )]

    # 构建章节列表
    chapters = []
    for i, (pos, title) in enumerate(matches):
        end_pos = matches[i + 1][0] if i + 1 < len(matches) else len(full_text)
        content = full_text[pos:end_pos]

        start_page = _estimate_page(pos, page_positions) if page_positions else 0
        end_page = _estimate_page(end_pos - 1, page_positions) if page_positions else 0

        chapters.append(ChapterInfo(
            name=title,
            sequence=i,
            start_pos=pos,
            end_pos=end_pos,
            start_page=start_page,
            end_page=end_page,
            content=content,
            token_count=len(content) // 2,  # 粗略估算
        ))

    # 如果第一个章节之前有内容（如封面、目录），作为"前言"
    if matches[0][0] > 100:
        preamble = full_text[:matches[0][0]]
        chapters.insert(0, ChapterInfo(
            name='前言/目录',
            sequence=-1,
            start_pos=0,
            end_pos=matches[0][0],
            start_page=1,
            end_page=_estimate_page(matches[0][0], page_positions) if page_positions else 0,
            content=preamble,
            token_count=len(preamble) // 2,
        ))

    logger.info(f"章节分割完成，共 {len(chapters)} 个章节")
    return chapters


def _is_toc_entry(title: str) -> bool:
    """判断是否为目录条目（而非正文章节标题）"""
    # 目录条目通常包含省略号或页码
    if '...' in title or '…' in title:
        return True
    # 末尾是纯数字（页码）
    if re.search(r'\d+\s*$', title) and len(title) < 30:
        return True
    return False
