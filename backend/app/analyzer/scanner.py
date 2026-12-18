"""
公告程序化扫描

从 xlsx 货物清单直接提取分标/分包结构化数据（不调 LLM），
从 docx 正文正则提取公告基本信息，
结果写入 NoticeLot / NoticeLotPackage / NoticeScanCache。
"""

import io
import json
import logging
import os
import re
import warnings
from collections import defaultdict
from datetime import datetime

import openpyxl
from docx import Document

from app import db
from app.models import NoticeLot, NoticeLotPackage, NoticeScanCache
from app.analyzer.extractor import extract_notice_files

logger = logging.getLogger(__name__)

# xlsx 货物清单标准列名（前12列，用于校验）
_EXPECTED_HEADERS = ['分标编号', '包名称', '分包编号', '项目单位', '需求单位',
                     '项目名称', '工程电压等级', '物资名称', '物资描述', '单位', '数量']


# ---------------------------------------------------------------------------
# docx 解析
# ---------------------------------------------------------------------------

def _parse_docx(data):
    """从 docx 字节中提取文本段落列表。"""
    doc = Document(io.BytesIO(data))
    lines = []
    for para in doc.paragraphs:
        t = para.text.strip()
        if t:
            lines.append(t)
    # 也提取表格文本
    for table in doc.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            line = '\t'.join(cells)
            if line.replace('\t', '').strip():
                lines.append(line)
    return lines


def _extract_docx_info(lines):
    """从 docx 文本行中正则提取公告基本信息。

    Returns:
        dict with: announcement_type, project_code, bid_deadline,
                   general_qual_type, agent_policy, chapter1_text, appendix_text
    """
    full_text = '\n'.join(lines)
    info = {
        'announcement_type': '',
        'project_code': '',
        'bid_deadline': '',
        'general_qual_type': '',
        'agent_policy': '',
        'chapter1_text': '',
        'appendix_text': '',
    }

    # 公告类型
    if '采购公告' in full_text[:500]:
        info['announcement_type'] = '采购'
    elif '招标公告' in full_text[:500]:
        info['announcement_type'] = '招标'

    # 项目编号
    m = re.search(r'(?:招标|采购)编号[：:]\s*(\w+)', full_text)
    if m:
        info['project_code'] = m.group(1)

    # 截止时间 —— 匹配 "截止时间" 附近的日期
    # 实测: "截止时间（投标截止时间，下同）为2026年3月29日20:00时" — 允许括号内容通过
    m = re.search(
        r'截止时间[^\n]{0,60}?(\d{4}年\d{1,2}月\d{1,2}日[\d:：时分秒点 ]*)',
        full_text,
    )
    if m:
        info['bid_deadline'] = m.group(1).strip()

    # 通用资质类型 —— 计数最大条款编号
    # 匹配 "（N）" 格式的条款编号，在 "通用资格要求" 之后
    qual_section = ''
    qual_start = full_text.find('通用资格要求')
    if qual_start >= 0:
        # 找到下一个 "专用资格要求" 或 "3.6" 或 "3.7" 作为结束
        qual_end = len(full_text)
        for marker in ['专用资格要求', '\n3.6', '\n3.7', '\n3.3 ']:
            pos = full_text.find(marker, qual_start + 10)
            if pos > 0:
                qual_end = min(qual_end, pos)
        qual_section = full_text[qual_start:qual_end]

    if qual_section:
        # 找所有 "（N）" 形式的条款编号
        clause_nums = re.findall(r'[（(](\d{1,2})[）)]', qual_section)
        if clause_nums:
            max_clause = max(int(n) for n in clause_nums)
            info['general_qual_type'] = f'通用{max_clause}条'
        info['general_qual_text'] = qual_section.strip()

    # 提取代理商政策（项目级全局规则）
    # 优先级：明确的"不接受" > "见专用资格" > "接受"
    # 典型表述：
    #   - "3.9本次招标不接受代理商投标"
    #   - "本次招标是否接受代理商投标见3.6专用资格要求"
    #   - "本次招标接受代理商投标"
    agent_policy = ''
    # 搜索范围：前 2/3 文本 + 8000字符（覆盖第3章资格要求段落）
    # 注：3.9 条款可能在文档后半部，需要更大的搜索窗口
    search_range = full_text[:len(full_text) * 2 // 3 + 8000]
    # 明确不接受：匹配 "3.X本次招标不接受" 或 "本次招标不接受"
    if re.search(r'(?:3\.\d+\s*)?本次(?:招标|采购)[^\n]{0,10}不接受代理商', search_range):
        agent_policy = '不接受代理商'
    # 见专用资格要求
    elif re.search(r'是否接受代理商[^\n]{0,20}(?:见|详见)[^\n]{0,10}(?:专用资格|专用资质|3\.6)', search_range):
        agent_policy = '见专用资格要求'
    # 明确接受
    elif re.search(r'本次(?:招标|采购)[^\n]{0,5}接受代理商', search_range):
        agent_policy = '接受代理商'
    info['agent_policy'] = agent_policy
    # 提取代理商政策原文句子
    agent_policy_match = re.search(r'(?:3\.\d+\s*)?本次(?:招标|采购)[^\n]{0,30}(?:不接受|接受)代理商[^\n]*', search_range)
    if not agent_policy_match:
        agent_policy_match = re.search(r'是否接受代理商[^\n]*', search_range)
    if agent_policy_match:
        info['agent_policy_text'] = agent_policy_match.group(0).strip()

    # 缓存资质相关文本（第1章 ~ 第4章之前，涵盖通用/专用资格要求段落）
    ch1_start = 0
    cache_end = len(full_text)
    last_chapter_end = len(full_text)  # 最后一个"第X章"之后的内容起点
    for i, line in enumerate(lines):
        if re.match(r'^第[一1]\u7ae0\s', line):
            ch1_start = sum(len(l) + 1 for l in lines[:i])
        elif re.match(r'^第[四4]\u7ae0\s', line):
            cache_end = sum(len(l) + 1 for l in lines[:i])
        # 记录最后一个"第X章"的结束位置（下一行起始）
        if re.match(r'^第[一二三四五六七八九十\d]+\u7ae0\s', line):
            last_chapter_end = sum(len(l) + 1 for l in lines[:i + 1])
    info['chapter1_text'] = full_text[ch1_start:cache_end].strip()

    # 提取附表文本（最后一章之后的内容：附表/附录/分标清单/专用资格要求表等）
    if last_chapter_end < len(full_text):
        appendix = full_text[last_chapter_end:].strip()
        if appendix:
            info['appendix_text'] = appendix
            logger.info('docx 附表文本 %d 字符（从位置 %d 开始）',
                        len(appendix), last_chapter_end)

    return info


# ---------------------------------------------------------------------------
# xlsx 安全遍历
# ---------------------------------------------------------------------------

# 单 Sheet 最多读取的行/列数。某些 xlsx 的 dimensions 属性会写成
# A1:XFD1048576（整张表的最大范围），openpyxl 在 read_only=False 模式下会
# 按这个范围逐行生成 16384 列的 tuple，几百万行 × 几十字节 ≈ 数十 GB 内存，
# 且耗时分钟级。这里强制截断，避免 OOM 卡死整机。
_MAX_SAFE_ROWS = 20000
_MAX_SAFE_COLS = 256


def _safe_iter_rows(ws, sheet_label=''):
    """带安全上限的 iter_rows，返回 list[tuple]。

    防御 dimensions 属性失真（如 A1:XFD1048524）导致的内存爆炸。
    """
    max_row = min(ws.max_row or 1, _MAX_SAFE_ROWS)
    max_col = min(ws.max_column or 1, _MAX_SAFE_COLS)
    if (ws.max_row and ws.max_row > _MAX_SAFE_ROWS) or \
       (ws.max_column and ws.max_column > _MAX_SAFE_COLS):
        logger.warning(
            'Sheet "%s" dimensions 异常 (%s)，截断到 %d 行 x %d 列',
            sheet_label or ws.title, ws.dimensions, max_row, max_col,
        )
    return list(ws.iter_rows(
        min_row=1, max_row=max_row,
        min_col=1, max_col=max_col,
        values_only=True,
    ))


# ---------------------------------------------------------------------------
# xlsx 货物清单解析
# ---------------------------------------------------------------------------

def _parse_goods_xlsx(data):
    """从货物清单 xlsx 中提取分标/分包结构。

    支持两种格式：
    - 标准格式: Row1 表头以 "分标编号" 开头 (23列)
    - 备选格式: Row1 为说明文字, Row2 表头以 "序号" 开头

    Returns:
        tuple: (lots_list, qualification_sheets)
            lots_list: 分标列表
            qualification_sheets: 专用资格要求 Sheet 内容 (dict or None)
    """
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        # read_only=False: 这些 xlsx 缺少 dimension 属性，read_only=True 只返回 1 列
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=False)

    lots = []
    qual_sheets = {}  # 专用资格要求 Sheet

    for sheet_name in wb.sheetnames:
        # 检测专用资格要求 Sheet
        # 实测命名："投标人专用资格要求"、"专用资格要求（132651）"、"资质要求"
        if '资格要求' in sheet_name or '资质要求' in sheet_name:
            ws = wb[sheet_name]
            rows = []
            for row in _safe_iter_rows(ws, sheet_name):
                cells = [str(c).strip() if c is not None else '' for c in row]
                if any(cells):
                    rows.append(cells)
            if rows:
                qual_sheets[sheet_name] = rows
            continue

        ws = wb[sheet_name]
        rows = _safe_iter_rows(ws, sheet_name)
        if not rows:
            continue

        # 检测表头格式
        header = [str(c).strip() if c else '' for c in rows[0]]
        col_map = _detect_column_map(header, rows)
        if col_map is None:
            logger.debug('Sheet "%s" 无法识别为货物清单格式，跳过', sheet_name)
            continue

        data_rows = rows[col_map['data_start']:]
        if not data_rows:
            continue

        lot_data = _parse_sheet_rows(sheet_name, data_rows, col_map)
        if lot_data:
            lots.append(lot_data)

    wb.close()
    return lots, qual_sheets if qual_sheets else None


def _detect_column_map(header, rows):
    """检测表头格式并返回列索引映射。

    Returns:
        dict with: lot_code, pkg_name, sub_code, unit_name, voltage,
                   material, delivery, data_start
        或 None（无法识别）
    """
    # 标准格式: Row1 = [分标编号, 包名称, 分包编号, 项目单位, 需求单位, ..., 物资名称, ..., 首批交货日期]
    if len(header) >= 10 and header[0] == '分标编号':
        return {
            'lot_code': 0, 'pkg_name': 1, 'sub_code': 2,
            'unit_name': 4, 'voltage': 6, 'material': 7,
            'delivery': 11, 'data_start': 1,
        }

    # 备选格式: Row1=说明, Row2=[序号, 分标编号, 分标名称, 分包名称, ...]
    if len(rows) >= 2:
        row2 = [str(c).strip() if c else '' for c in rows[1]]
        if len(row2) >= 6 and row2[0] == '序号' and '分标' in row2[1]:
            # 找到关键列的位置
            col = {'data_start': 2}  # 数据从 Row3 开始
            for i, h in enumerate(row2):
                if h == '分标编号':
                    col['lot_code'] = i
                elif h in ('分包名称', '包名称'):
                    col['pkg_name'] = i
                elif h == '分包编号':
                    col['sub_code'] = i
                elif h == '需求单位':
                    col['unit_name'] = i
                elif h == '工程电压等级':
                    col['voltage'] = i
                elif h in ('商品名称', '物资名称'):
                    col['material'] = i
                elif '交货' in h or '到货' in h:
                    col['delivery'] = i
            # 必须有 lot_code
            if 'lot_code' in col:
                col.setdefault('pkg_name', col.get('lot_code', 0) + 2)
                col.setdefault('sub_code', -1)
                col.setdefault('unit_name', -1)
                col.setdefault('voltage', -1)
                col.setdefault('material', -1)
                col.setdefault('delivery', -1)
                return col

    return None


def _safe_cell(row, idx):
    """安全获取行中指定索引的单元格值。"""
    if idx < 0 or idx >= len(row) or row[idx] is None:
        return ''
    val = row[idx]
    if hasattr(val, 'strftime'):
        return val.strftime('%Y-%m-%d')
    return str(val).strip()


def _parse_sheet_rows(sheet_name, data_rows, col_map):
    """解析单个 Sheet 的数据行。"""
    # 提取分标编号
    lot_code = ''
    for row in data_rows:
        v = _safe_cell(row, col_map['lot_code'])
        if v:
            lot_code = v
            break

    packages = defaultdict(lambda: {
        'items': 0, 'sub_codes': set(), 'units': set(), 'dates': [],
    })
    materials = set()
    voltages = set()

    for row in data_rows:
        if len(row) < 3:
            continue
        pkg_name = _safe_cell(row, col_map['pkg_name']) or '包1'
        sub_code = _safe_cell(row, col_map['sub_code'])
        unit_name = _safe_cell(row, col_map['unit_name'])
        voltage = _safe_cell(row, col_map['voltage'])
        material = _safe_cell(row, col_map['material'])
        delivery = _safe_cell(row, col_map['delivery'])

        pkg = packages[pkg_name]
        pkg['items'] += 1
        if sub_code:
            pkg['sub_codes'].add(sub_code)
        if unit_name:
            pkg['units'].add(unit_name)
        if delivery:
            pkg['dates'].append(delivery)
        if material:
            cat = material.split(',')[0].split('，')[0].strip()
            if cat:
                materials.add(cat)
        if voltage and voltage != '无电压等级':
            voltages.add(voltage)

    if not packages:
        return None

    pkg_list = []
    for pkg_name in sorted(packages.keys()):
        pkg = packages[pkg_name]
        dates = sorted(pkg['dates'])
        pkg_list.append({
            'package_name': pkg_name,
            'sub_package_code': sorted(pkg['sub_codes'])[0] if pkg['sub_codes'] else '',
            'item_count': pkg['items'],
            'project_units': sorted(pkg['units']),
            'delivery_start': dates[0] if dates else '',
            'delivery_end': dates[-1] if dates else '',
        })

    return {
        'lot_code': lot_code,
        'lot_name': sheet_name,
        'packages': pkg_list,
        'item_count': sum(p['item_count'] for p in pkg_list),
        'material_categories': sorted(materials)[:20],
        'voltage_levels': ', '.join(sorted(voltages)) if voltages else '',
    }


# ---------------------------------------------------------------------------
# 附件 xlsx 简单序列化
# ---------------------------------------------------------------------------

# 单个附件 xlsx 序列化后最大字节数（2 MB）
_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024
# 单个 Sheet 最多保留行数
_ATTACHMENT_MAX_ROWS = 3000


def _serialize_attachment_xlsx(data, name):
    """将附件 xlsx 内容序列化为可 JSON 存储的格式。

    优化：
    - 去掉每行末尾的连续空单元格（大幅减少 JSON 体积）
    - 单 Sheet 最多保留 _ATTACHMENT_MAX_ROWS 行
    - 序列化后超过 _ATTACHMENT_MAX_BYTES 时截断
    """
    try:
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="Workbook contains no default style")
            wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=False)

        sheets = {}
        for sn in wb.sheetnames:
            ws = wb[sn]
            rows = []
            for row in _safe_iter_rows(ws, sn):
                cells = [str(c).strip() if c is not None else '' for c in row]
                if not any(cells):
                    continue
                # 去掉行尾连续的空字符串
                while cells and cells[-1] == '':
                    cells.pop()
                if cells:
                    rows.append(cells)
                if len(rows) >= _ATTACHMENT_MAX_ROWS:
                    logger.warning('附件 xlsx Sheet "%s" 超过 %d 行，截断', sn, _ATTACHMENT_MAX_ROWS)
                    break
            if rows:
                sheets[sn] = rows
        wb.close()

        result = {'name': name, 'sheets': sheets}
        # 总体大小保护
        serialized = json.dumps(result, ensure_ascii=False)
        if len(serialized.encode('utf-8')) > _ATTACHMENT_MAX_BYTES:
            logger.warning('附件 xlsx "%s" 序列化后 %.1f MB，超过上限，仅保留元信息',
                           name, len(serialized.encode('utf-8')) / 1024 / 1024)
            # 只保留每个 Sheet 的前20行（表头+样例），供 LLM 理解结构
            for sn in sheets:
                sheets[sn] = sheets[sn][:20]
            result = {'name': name, 'sheets': sheets, '_truncated': True}
        return result
    except Exception as e:
        logger.warning('附件 xlsx 解析失败 (%s): %s', name, e)
        return None


# ---------------------------------------------------------------------------
# 附件 xlsx 投标人类型程序化提取
# ---------------------------------------------------------------------------

# 投标人类别列的关键词
_BIDDER_COL_KEYWORDS = ['投标人类别', '应答人类别', '允许投标人', '允许应答人',
                        '投标人类型', '应答人类型']

_REQ_COL_MAP = {
    'performance': ['业绩要求', '销售业绩', '合同业绩', '供货业绩'],
    'license': ['生产许可证', '入网许可证', '检测合格证'],
    'test_report': ['试验报告', '检测报告', '鉴定报告'],
    'certification': ['认证证书', '3C认证', 'CCC认证', 'ISO'],
    'other': ['其他资质', '其它资质', '其他要求', '其它要求', '备注'],
}


def _extract_bidder_types_from_attachments(attachment_content):
    """从附件 xlsx 的结构化表格中提取投标人类型和资质要求。

    识别包含 "投标人类别" 等列头的 Sheet，按行提取每个分标的信息。
    支持用 lot_code（标段编号）或 lot_name（标段名称）作为匹配键。

    Args:
        attachment_content: list of dicts, 每个 dict 含 {name, sheets}

    Returns:
        dict: {lot_code_or_name -> {bidder_type: str, requirements: dict}}
    """
    result = {}  # lot_code_or_name -> {bidder_type, requirements}

    for att in (attachment_content or []):
        sheets = att.get('sheets') or {}
        for sheet_name, rows in sheets.items():
            if not rows or len(rows) < 2:
                continue

            # 检测表头行（取前3行寻找）
            header_row_idx = -1
            header = None
            for idx in range(min(3, len(rows))):
                row_text = ' '.join(str(c) for c in rows[idx])
                if any(kw in row_text for kw in _BIDDER_COL_KEYWORDS):
                    header_row_idx = idx
                    header = rows[idx]
                    break

            if header is None:
                continue

            # 映射列索引
            name_col = -1   # 分标/标段名称列
            code_col = -1   # 分标/标段编号列（优先用于匹配）
            bidder_col = -1  # 投标人类别列
            req_cols = {}  # {req_key: col_idx}

            # 优先扫描当前表头行
            for ci, h in enumerate(header):
                h = str(h).strip()
                if not h:
                    continue
                if '分标编号' in h or '标段编号' in h:
                    code_col = ci
                elif '分标名称' in h or '标段名称' in h or ('分标' in h and '编号' not in h):
                    name_col = ci
                elif any(kw in h for kw in _BIDDER_COL_KEYWORDS):
                    bidder_col = ci
                else:
                    for req_key, kws in _REQ_COL_MAP.items():
                        if any(kw in h for kw in kws):
                            req_cols[req_key] = ci
                            break

            # 如果表头不在第 0 行（双行表头），上方行可能含标段编号/名称列标签
            if header_row_idx > 0 and (code_col < 0 or name_col < 0):
                for prev_idx in range(header_row_idx):
                    for ci, h in enumerate(rows[prev_idx]):
                        h = str(h).strip()
                        if not h:
                            continue
                        if code_col < 0 and ('分标编号' in h or '标段编号' in h):
                            code_col = ci
                        elif name_col < 0 and ('分标名称' in h or '标段名称' in h or ('分标' in h and '编号' not in h)):
                            name_col = ci

            if bidder_col < 0:
                continue

            # 如果仍没找到名称列，用第一列
            if name_col < 0:
                name_col = 0

            logger.info('附件 "%s" Sheet "%s": 投标人类别列=%d, 标段名称列=%d, 标段编号列=%d, 资质列=%s',
                        att.get('name', ''), sheet_name, bidder_col, name_col, code_col, list(req_cols.keys()))

            # 提取数据行
            for row in rows[header_row_idx + 1:]:
                lot_name = str(row[name_col]).strip() if (name_col >= 0 and name_col < len(row)) else ''
                lot_code = str(row[code_col]).strip() if (code_col >= 0 and code_col < len(row)) else ''
                # 至少有一个标识
                if not lot_name and not lot_code:
                    continue
                bidder = str(row[bidder_col]).strip() if bidder_col < len(row) else ''

                reqs = {}
                for req_key, col_idx in req_cols.items():
                    val = str(row[col_idx]).strip() if col_idx < len(row) else ''
                    if val and val != '-' and val != 'None':
                        reqs[req_key] = val

                if bidder or reqs:
                    info = {'bidder_type': bidder, 'requirements': reqs}
                    # 优先用 lot_code 做键（精确匹配），同时用 lot_name 做备用键
                    if lot_code:
                        result[lot_code] = info
                    if lot_name:
                        result[lot_name] = info

    if result:
        logger.info('从附件提取 %d 个分标的投标人类型信息', len(result))
    return result


# ---------------------------------------------------------------------------
# 附件"需求一览表"格式解析（标准货物清单的回退方案）
# ---------------------------------------------------------------------------

# 需求一览表列头关键词映射
_DEMAND_PKG_KEYWORDS = ['包名称', '包号', '分包名称']
_DEMAND_PROCUREMENT_KEYWORDS = ['采购范围', '采购内容', '项目描述']
_DEMAND_QUAL_KEYWORDS = ['专用资格', '资质要求', '资质业绩', '业绩要求']
_DEMAND_BIDDER_KEYWORDS_COL = ['代理', '厂商要求', '投标人类别', '应答人类别']


def _parse_demand_list_from_attachments(attachment_content):
    """从附件中的"需求一览表"格式 Sheet 提取分标信息。

    当标准货物清单（goods_xlsx）未能提取到分标时，扫描附件 xlsx 中
    含 "分标编号" 列头的 Sheet，按行提取分标结构。

    Returns:
        list[dict]: 分标数据列表，格式同 _parse_goods_xlsx 返回值
    """
    if not attachment_content:
        return []

    # lot_code -> aggregated info
    lot_agg = {}  # {code: {name, pkg_names, item_count, bidder, reqs, procurement}}

    for att in attachment_content:
        sheets = att.get('sheets') or {}
        for sheet_name, rows in sheets.items():
            if not rows or len(rows) < 2:
                continue

            header = [str(c).strip() if c else '' for c in rows[0]]

            # 必须含 "分标编号" 且不是标准货物清单格式（标准格式第一列就是"分标编号"）
            if '分标编号' not in header or header[0] == '分标编号':
                continue

            # 动态映射列索引
            col = {}  # key -> col_index
            for i, h in enumerate(header):
                if not h:
                    continue
                if h == '分标编号':
                    col['lot_code'] = i
                elif h == '分标名称':
                    col['lot_name'] = i
                elif any(kw == h for kw in _DEMAND_PKG_KEYWORDS):
                    col['pkg_name'] = i
                elif any(kw in h for kw in _DEMAND_PROCUREMENT_KEYWORDS):
                    col['procurement'] = i
                elif any(kw in h for kw in _DEMAND_QUAL_KEYWORDS):
                    col['qualification'] = i
                elif any(kw in h for kw in _DEMAND_BIDDER_KEYWORDS_COL):
                    col['bidder'] = i
                elif h == '备注':
                    col['remark'] = i
                elif h == '最高限价（万元）' or h == '最高限价':
                    col['max_price'] = i

            if 'lot_code' not in col:
                continue

            logger.info('附件 "%s" Sheet "%s": 识别为需求一览表格式, 列映射=%s',
                        att.get('name', ''), sheet_name, col)

            # 提取数据行
            for row in rows[1:]:
                cells = [str(c).strip() if c else '' for c in row]
                code = cells[col['lot_code']] if col['lot_code'] < len(cells) else ''
                if not code or not any(c.isalnum() for c in code):
                    continue
                # 跳过注释/说明行
                if any(kw in code for kw in ('注：', '说明', '备注', '要求', '提供')):
                    continue

                def _get(key):
                    idx = col.get(key, -1)
                    return cells[idx].strip() if 0 <= idx < len(cells) else ''

                name = _get('lot_name')
                pkg = _get('pkg_name')
                procurement = _get('procurement')
                qualification = _get('qualification')
                remark = _get('remark')

                # 投标人类型：优先从专用列取，否则从备注中检测
                bidder = _get('bidder')
                if not bidder and remark:
                    for kw in ('制造商', '代理商', '集货商'):
                        if kw in remark:
                            bidder = remark
                            break

                if code not in lot_agg:
                    lot_agg[code] = {
                        'name': name,
                        'pkg_names': set(),
                        'item_count': 0,
                        'bidder': bidder,
                        'qualification': qualification,
                        'procurement': procurement,
                    }
                agg = lot_agg[code]
                agg['item_count'] += 1
                if not agg['name'] and name:
                    agg['name'] = name
                if pkg:
                    agg['pkg_names'].add(pkg)
                if not agg['bidder'] and bidder:
                    agg['bidder'] = bidder
                if not agg['qualification'] and qualification:
                    agg['qualification'] = qualification
                if not agg['procurement'] and procurement:
                    agg['procurement'] = procurement

    # 转换为 lots_data 格式
    results = []
    for code, agg in lot_agg.items():
        packages = []
        for pn in sorted(agg['pkg_names']):
            packages.append({
                'package_name': pn,
                'sub_package_code': '',
                'item_count': 0,
                'project_units': [],
                'delivery_start': '',
                'delivery_end': '',
            })

        other_reqs = {}
        if agg['qualification']:
            other_reqs['qualification'] = agg['qualification']
        if agg['procurement']:
            other_reqs['procurement'] = agg['procurement']

        results.append({
            'lot_code': code,
            'lot_name': agg['name'],
            'packages': packages,
            'item_count': agg['item_count'] if agg['item_count'] > 1 else 0,
            'material_categories': [],
            'voltage_levels': '',
            'bidder_type': agg['bidder'],
            'other_requirements': other_reqs,
        })

    if results:
        logger.info('从附件"需求一览表"提取 %d 个分标', len(results))
    return results


# ---------------------------------------------------------------------------
# 主扫描函数
# ---------------------------------------------------------------------------

def scan_notice(notice):
    """扫描单个公告，提取分标/分包结构化数据并写入数据库。

    Args:
        notice: Notice 模型对象

    Returns:
        NoticeScanCache 对象
    """
    # 查找 ZIP 文件
    zip_path = _find_zip_path(notice.file_path)
    if not zip_path:
        return _save_scan_error(notice, f'未找到公告 ZIP 文件: {notice.file_path}')

    logger.info('扫描公告 %s: %s', notice.project_code, zip_path)

    # 提取文件
    files = extract_notice_files(zip_path)
    if not files['docx_data'] and not files['goods_xlsx_data']:
        return _save_scan_error(notice, '未从 ZIP 中提取到 docx 或 xlsx')

    # 解析 docx
    docx_info = {}
    if files['docx_data']:
        try:
            lines = _parse_docx(files['docx_data'])
            docx_info = _extract_docx_info(lines)
        except Exception as e:
            logger.warning('docx 解析失败 (%s): %s', notice.project_code, e)

    # 解析 xlsx 货物清单
    lots_data = []
    qual_from_goods = None
    if files['goods_xlsx_data']:
        try:
            lots_data, qual_from_goods = _parse_goods_xlsx(files['goods_xlsx_data'])
        except Exception as e:
            logger.warning('xlsx 解析失败 (%s): %s', notice.project_code, e)

    # 解析附件 xlsx
    attachment_content = []
    has_attachment = bool(files['attachment_xlsx'])
    # 如果货物清单 xlsx 中包含专用资格要求 Sheet，也视为有附件
    if qual_from_goods:
        has_attachment = True
        attachment_content.append({'name': '货物清单内专用资格要求', 'sheets': qual_from_goods})
    for att in files['attachment_xlsx']:
        serialized = _serialize_attachment_xlsx(att['data'], att['name'])
        if serialized:
            attachment_content.append(serialized)

    # 内嵌 docx/pdf/doc/txt 等文本类附件（由 extractor 预算截断后提供）
    embedded_texts = files.get('embedded_texts') or []
    if embedded_texts:
        has_attachment = True
        for emb in embedded_texts:
            attachment_content.append({
                'name': emb.get('name', ''),
                'kind': emb.get('kind', ''),
                'text': emb.get('text', ''),
            })
        logger.info('公告 %s 加入 %d 条内嵌文本附件', notice.project_code, len(embedded_texts))

    # 从附件提取投标人类型
    bidder_map = _extract_bidder_types_from_attachments(attachment_content)
    bidder_code_map = files.get('bidder_code_map', {})
    if bidder_code_map:
        logger.info('公告 %s 加载到投标人类别代码定义: %s',
                    notice.project_code, list(bidder_code_map.keys()))

    # 回退：标准货物清单无分标时，尝试从附件"需求一览表"提取
    if not lots_data and attachment_content:
        demand_lots = _parse_demand_list_from_attachments(attachment_content)
        if demand_lots:
            lots_data = demand_lots
            logger.info('公告 %s 使用"需求一览表"回退方案，提取 %d 个分标',
                        notice.project_code, len(demand_lots))

    # 清除旧数据
    _clear_scan_data(notice.id)

    # 写入分标/分包
    lot_count = 0
    for lot_data in lots_data:
        lot_name = lot_data['lot_name']

        # 合并投标人类型：lot_data 自带（需求一览表） + bidder_map（专用资格表）
        # 优先用 lot_code 匹配（精确），其次用 lot_name
        bidder_type = lot_data.get('bidder_type', '')
        lot_code = lot_data.get('lot_code', '')
        att_info = bidder_map.get(lot_code) or bidder_map.get(lot_name) or {}
        if not bidder_type:
            bidder_type = att_info.get('bidder_type', '')
        # 将字母代码（A/B/D）展开为完整描述
        if bidder_type and bidder_code_map:
            bidder_type = bidder_code_map.get(bidder_type, bidder_type)

        # 合并其它要求
        other_reqs = lot_data.get('other_requirements', {})
        if isinstance(other_reqs, str):
            try:
                other_reqs = json.loads(other_reqs)
            except (json.JSONDecodeError, TypeError):
                other_reqs = {}
        for k, v in att_info.get('requirements', {}).items():
            if k not in other_reqs or not other_reqs[k]:
                other_reqs[k] = v

        lot = NoticeLot(
            notice_id=notice.id,
            lot_code=lot_data['lot_code'],
            lot_name=lot_name,
            package_count=len(lot_data['packages']),
            item_count=lot_data['item_count'],
            material_categories=json.dumps(lot_data['material_categories'], ensure_ascii=False),
            voltage_levels=lot_data['voltage_levels'],
            bidder_type=bidder_type,
            other_requirements=json.dumps(other_reqs, ensure_ascii=False) if other_reqs else None,
        )
        db.session.add(lot)
        db.session.flush()  # 获取 lot.id

        for pkg_data in lot_data['packages']:
            pkg = NoticeLotPackage(
                lot_id=lot.id,
                package_name=pkg_data['package_name'],
                sub_package_code=pkg_data['sub_package_code'],
                item_count=pkg_data['item_count'],
                project_units=json.dumps(pkg_data['project_units'], ensure_ascii=False),
                delivery_start=pkg_data['delivery_start'],
                delivery_end=pkg_data['delivery_end'],
            )
            db.session.add(pkg)

        lot_count += 1

    # 写入扫描缓存
    cache = NoticeScanCache.query.filter_by(notice_id=notice.id).first()
    if not cache:
        cache = NoticeScanCache(notice_id=notice.id)
        db.session.add(cache)

    cache.announcement_type = (
        docx_info.get('announcement_type', '')
        or (notice.notice_type_name or '').replace('公告', '').strip()
        # notice_type_name 形如 "招标公告"/"采购公告"，去掉"公告"与 docx 正则结果一致
    )
    cache.bid_deadline = docx_info.get('bid_deadline', '')
    cache.general_qual_type = docx_info.get('general_qual_type', '')
    cache.general_qual_text = docx_info.get('general_qual_text', '')
    cache.agent_policy = docx_info.get('agent_policy', '')
    cache.agent_policy_text = docx_info.get('agent_policy_text', '')
    cache.has_attachment_xlsx = has_attachment
    cache.attachment_xlsx_content = (
        json.dumps(attachment_content, ensure_ascii=False) if attachment_content else None
    )
    cache.chapter1_text = docx_info.get('chapter1_text', '')
    cache.appendix_text = docx_info.get('appendix_text', '') or None
    cache.scan_time = datetime.utcnow()
    cache.scan_status = 'done'
    cache.error_msg = None
    cache.lot_count = lot_count

    db.session.commit()

    # 重新关联 BidDownloadTask 到新的 NoticeLot（通过 lot_code 匹配）
    _relink_bid_download_tasks(notice.id)

    # 顺便刷新文件清单缓存（/api/notices/<id>/files 加速）
    try:
        from app.routes.files import update_files_cache
        update_files_cache(notice)
    except Exception as e:
        logger.warning('公告 %s 更新 files 缓存失败: %s', notice.project_code, e)

    logger.info(
        '公告 %s 扫描完成: %d 个分标, 类型=%s, 有附件=%s',
        notice.project_code, lot_count,
        cache.announcement_type, has_attachment,
    )
    return cache


def scan_all_pending():
    """扫描所有有文件但未扫描的公告。

    Returns:
        tuple: (success_count, total_count)
    """
    from app.models import Notice

    scanned_ids = db.session.query(NoticeScanCache.notice_id).filter(
        NoticeScanCache.scan_status == 'done'
    ).subquery()

    pending = Notice.query.filter(
        Notice.file_path.isnot(None),
        Notice.file_path != '',
        ~Notice.id.in_(db.session.query(scanned_ids))
    ).all()

    if not pending:
        logger.info('没有待扫描的公告')
        return 0, 0

    logger.info('开始批量扫描 %d 条公告', len(pending))
    success = 0
    for notice in pending:
        try:
            scan_notice(notice)
            success += 1
        except Exception as e:
            db.session.rollback()
            logger.warning('扫描失败 %s: %s', notice.project_code, e)
            _save_scan_error(notice, str(e))

    logger.info('批量扫描完成: %d/%d 成功', success, len(pending))
    return success, len(pending)


# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

def _find_zip_path(file_path):
    """从 Notice.file_path 找到实际的 ZIP 文件路径。"""
    if not file_path or not os.path.isdir(file_path):
        return None
    for fname in sorted(os.listdir(file_path)):
        if fname.lower().endswith('.zip'):
            return os.path.join(file_path, fname)
    return None


def _clear_scan_data(notice_id):
    """清除公告的旧扫描数据。"""
    from app.models import BidDownloadTask
    # 先删 packages（外键依赖 lots）
    lot_ids = [l.id for l in NoticeLot.query.filter_by(notice_id=notice_id).all()]
    if lot_ids:
        NoticeLotPackage.query.filter(NoticeLotPackage.lot_id.in_(lot_ids)).delete(
            synchronize_session=False
        )
        # 断开 BidDownloadTask 对 lot 的外键引用（置 NULL）
        BidDownloadTask.query.filter(BidDownloadTask.lot_id.in_(lot_ids)).update(
            {BidDownloadTask.lot_id: None}, synchronize_session=False
        )
    NoticeLot.query.filter_by(notice_id=notice_id).delete()


def _relink_bid_download_tasks(notice_id):
    """扫描完成后，将 BidDownloadTask 通过 lot_code 重新关联到新的 NoticeLot。"""
    from app.models import BidDownloadTask
    tasks = BidDownloadTask.query.filter(
        BidDownloadTask.notice_id == notice_id,
        BidDownloadTask.lot_id.is_(None),
        BidDownloadTask.lot_code.isnot(None),
    ).all()
    if not tasks:
        return
    lots = NoticeLot.query.filter_by(notice_id=notice_id).all()
    lot_map = {l.lot_code: l for l in lots if l.lot_code}
    relinked = 0
    for t in tasks:
        lot = lot_map.get(t.lot_code)
        if lot:
            t.lot_id = lot.id
            relinked += 1
    if relinked:
        db.session.commit()
        logger.info('公告 %d: 重新关联 %d 个 BidDownloadTask 到 NoticeLot', notice_id, relinked)


def _save_scan_error(notice, error_msg):
    """保存扫描错误状态。"""
    cache = NoticeScanCache.query.filter_by(notice_id=notice.id).first()
    if not cache:
        cache = NoticeScanCache(notice_id=notice.id)
        db.session.add(cache)
    cache.scan_status = 'error'
    cache.error_msg = error_msg
    cache.scan_time = datetime.utcnow()
    db.session.commit()
    logger.warning('公告 %s 扫描失败: %s', notice.project_code, error_msg)
    return cache
