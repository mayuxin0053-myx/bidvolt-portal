"""
招标公告 AI 分析模块
从公告文件中提取资质要求，通过 LLM 生成结构化数据
"""

import io
import os
import json
import re
import time
import threading
import zipfile
import logging
import collections
from concurrent.futures import ThreadPoolExecutor, as_completed

logger = logging.getLogger(__name__)


def _open_zip(data_or_path):
    """打开 ZIP 文件（兼容 GBK 编码文件名）"""
    if isinstance(data_or_path, bytes):
        return zipfile.ZipFile(io.BytesIO(data_or_path), metadata_encoding='gbk')
    return zipfile.ZipFile(data_or_path, metadata_encoding='gbk')


def _read_docx(data):
    """从 docx 字节数据提取全部文本（段落 + 表格）"""
    import docx
    doc = docx.Document(io.BytesIO(data))
    lines = []
    for para in doc.paragraphs:
        t = para.text.strip()
        if t:
            lines.append(t)
    for table in doc.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            line = '\t'.join(cells)
            if line.replace('\t', '').strip():
                lines.append(line)
    return '\n'.join(lines)


def _read_xlsx(data):
    """从 xlsx 字节数据提取文本"""
    import warnings
    import openpyxl
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True)
    result = []
    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        result.append(f'=== Sheet: {sheet_name} ===')
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) if c is not None else '' for c in row]
            line = '\t'.join(cells).rstrip()
            if line.replace('\t', '').strip():
                result.append(line)
    return '\n'.join(result)


def _extract_text_from_zip(data_or_path, max_chars=30000):
    """从 ZIP 文件递归提取所有 docx/xlsx 文本"""
    texts = []
    total_chars = [0]

    def _walk(src, depth=0):
        if depth > 3 or total_chars[0] >= max_chars:
            return
        try:
            with _open_zip(src) as zf:
                for info in zf.infolist():
                    if info.is_dir() or total_chars[0] >= max_chars:
                        continue
                    name = info.filename
                    lower = name.lower()
                    try:
                        data = zf.read(info)
                    except Exception:
                        continue
                    if lower.endswith('.zip'):
                        _walk(data, depth + 1)
                    elif lower.endswith(('.docx', '.wps')):
                        try:
                            text = _read_docx(data)
                            texts.append(f'--- {name} ---\n{text}')
                            total_chars[0] += len(text)
                        except Exception as e:
                            logger.warning(f'读取 docx/wps 失败 {name}: {e}')
                    elif lower.endswith(('.xlsx', '.et')):
                        try:
                            text = _read_xlsx(data)
                            texts.append(f'--- {name} ---\n{text}')
                            total_chars[0] += len(text)
                        except Exception as e:
                            logger.warning(f'读取 xlsx/et 失败 {name}: {e}')
        except Exception as e:
            logger.warning(f'打开 ZIP 失败: {e}')

    _walk(data_or_path)
    combined = '\n\n'.join(texts)
    if len(combined) > max_chars:
        combined = combined[:max_chars] + '\n...(文本过长已截断)'
    return combined


def extract_notice_text(file_path, max_chars=30000):
    """从公告文件目录提取所有文档文本"""
    if not file_path or not os.path.isdir(file_path):
        return ''
    all_texts = []
    for fname in sorted(os.listdir(file_path)):
        fpath = os.path.join(file_path, fname)
        if not os.path.isfile(fpath):
            continue
        if fname.lower().endswith('.zip'):
            text = _extract_text_from_zip(fpath, max_chars)
            if text:
                all_texts.append(text)
        elif fname.lower().endswith(('.docx', '.wps')):
            try:
                with open(fpath, 'rb') as f:
                    text = _read_docx(f.read())
                all_texts.append(f'--- {fname} ---\n{text}')
            except Exception:
                pass
        elif fname.lower().endswith(('.xlsx', '.et')):
            try:
                with open(fpath, 'rb') as f:
                    text = _read_xlsx(f.read())
                all_texts.append(f'--- {fname} ---\n{text}')
            except Exception:
                pass
    return '\n\n'.join(all_texts)


# ---------------------------------------------------------------------------
# JSON 解析（容错）
# ---------------------------------------------------------------------------

def _parse_json_robust(text):
    """尝试解析 JSON，如果截断不完整则自动修复。"""
    # 1) 直接解析
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # 2) 截断修复策略 A: 截至最后一个完整对象 '}'
    last_complete = text.rfind('}')
    if last_complete > 0:
        candidate = text[:last_complete + 1].rstrip().rstrip(',')
        open_brackets = candidate.count('[') - candidate.count(']')
        candidate += ']' * max(open_brackets, 0)
        try:
            result = json.loads(candidate)
            logger.warning('JSON 截断修复成功-策略A（原 %d 字符 -> 截取至 %d）',
                           len(text), last_complete + 1)
            return result
        except json.JSONDecodeError:
            pass

    # 3) 截断修复策略 B: 丢弃最后一个不完整的对象，保留之前的完整对象
    #    适用于截断发生在字符串值内部的情况
    last_obj_end = -1
    depth = 0
    in_string = False
    escape = False
    for i, ch in enumerate(text):
        if escape:
            escape = False
            continue
        if ch == '\\':
            if in_string:
                escape = True
            continue
        if ch == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                last_obj_end = i

    if last_obj_end > 0:
        candidate = text[:last_obj_end + 1].rstrip().rstrip(',')
        open_brackets = candidate.count('[') - candidate.count(']')
        candidate += ']' * max(open_brackets, 0)
        try:
            result = json.loads(candidate)
            logger.warning('JSON 截断修复成功-策略B（原 %d 字符 -> 截取至 %d，丢弃不完整对象）',
                           len(text), last_obj_end + 1)
            return result
        except json.JSONDecodeError:
            pass

    logger.error('JSON 解析失败（含截断修复）\n内容: %s', text[:1000])
    raise ValueError(f'LLM 返回的内容不是有效 JSON: {text[:200]}')


SYSTEM_PROMPT = """你是国网招标/采购公告分析助手。请从文档中提取每个分标的资质要求信息。

术语说明：招标公告中用“投标人”“中标”，采购公告（竞争性谈判）中用“应答人”“成交”，含义相同。

专用资格要求表典型列头（招标）：序号、招标编号、项目名称（包名称）、投标人类别、货物名称、销售业绩要求、生产许可证或检测合格证（入网许可证）、产品型式试验报告或检测报告或鉴定报告、3C认证证书、其他资质要求
专用资格要求表典型列头（采购）：序号、分标编号、分标名称、允许应答人类别、销售业绩要求、生产许可证或检测合格证(入网许可证)、产品型式试验报告或检测报告或鉴定报告、3C认证证书、其他资质要求、备注、物资类别

以 JSON 数组格式返回，每个元素包含以下字段（无相关信息则填 ""）：

- lot_code: 分标编号（如 132652-2209058-1102）
- material_name: 分标名称（如 周转箱-配送、交流避雷器）
- contract_package: 分包名称（如 包1、包2，无则填""）
- bidder_type: 允许投标人/应答人类别（A/B/C 或 "制造商/代理商"、"制造商/代理商/集货商"）
- bidder_requirement: 其他投标人/应答人要求（注册资金、企业资格、地域限制等）
- performance_requirement: 销售业绩/合同业绩/供货业绩要求（如 "近三年累计销售业绩不少于50万元"）
- license_requirement: 生产许可证/入网许可证/检测合格证要求
- test_report_requirement: 型式试验报告/检测报告/鉴定报告要求
- qualification_requirement: 3C认证、ISO认证、产品认证等资质证书要求
- other_requirement: 其他特殊要求（如代理授权书、环保资质等）

注意：
1. 每个分标单独一条记录，完整提取分标编号
2. 如果文档中有专用资格要求表格，请逐行提取每个分标的要求
3. 如果只有通用资格要求而无分标信息，提取为一条记录（lot_code 填 "通用"）
4. 仅返回 JSON 数组，无 markdown 标记
5. 简洁摘要，单字段不超 300 字"""


def analyze_with_llm(text, llm_config):
    """调用 LLM 分析文档文本，返回 (结构化资质要求列表, token_usage_dict)

    token_usage_dict: {'prompt_tokens': int, 'completion_tokens': int, 'llm_calls': 1}
    """
    from openai import OpenAI

    # timeout 与 max_retries 显式指定，避免默认 600s*3=1800s 的超长挂起
    client = OpenAI(
        api_key=llm_config['api_key'],
        base_url=llm_config['base_url'],
        timeout=llm_config.get('timeout', 180),
        max_retries=0,
    )

    user_content = f"请分析以下招标文档并提取分标资质要求：\n\n{text}"
    logger.debug('LLM 上下文 [system %d 字符]:\n%s', len(SYSTEM_PROMPT), SYSTEM_PROMPT)
    logger.debug('LLM 上下文 [user %d 字符]:\n%s', len(user_content), user_content)

    response = client.chat.completions.create(
        model=llm_config['model'],
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
        temperature=llm_config.get('temperature', 0.1),
        max_tokens=llm_config.get('max_tokens', 16384),
    )

    content = (response.choices[0].message.content or '').strip()
    finish_reason = response.choices[0].finish_reason
    logger.info('LLM 原始返回 (%d 字符, finish=%s): %s',
                len(content), finish_reason, content[:500])
    if finish_reason == 'length':
        logger.warning('LLM 输出因 max_tokens 截断，将尝试修复 JSON')

    if not content:
        raise ValueError('LLM 返回了空内容，可能是文本过长或模型不支持')

    # 清理可能的 markdown 代码块标记
    if content.startswith('```'):
        lines = content.split('\n')
        if lines[0].startswith('```'):
            lines = lines[1:]
        if lines and lines[-1].strip() == '```':
            lines = lines[:-1]
        content = '\n'.join(lines)

    # 尝试提取 JSON 部分（LLM 可能在 JSON 前后加了文字）
    if not content.startswith('[') and not content.startswith('{'):
        start = content.find('[')
        if start == -1:
            start = content.find('{')
        if start >= 0:
            content = content[start:]

    result = _parse_json_robust(content)

    # 校验: 必须是 dict 列表
    if isinstance(result, dict) and 'data' in result:
        result = result['data']
    if not isinstance(result, list):
        result = [result]

    # 空数组是合理返回（公告无专用资格要求）
    if isinstance(result, list) and len(result) == 0:
        logger.info('LLM 返回空数组，该公告可能无专用资格要求')
        return []

    # 过滤非 dict 元素（LLM 可能返回纯字符串数组）
    valid = [r for r in result if isinstance(r, dict)]
    if not valid:
        logger.error('解析结果中没有有效的 dict 对象，原始类型: %s',
                     [type(r).__name__ for r in result[:5]])
        raise ValueError(
            'LLM 返回的 JSON 格式不符合预期（需要对象数组，实际返回了字符串数组），'
            '请尝试更换更强的模型或减少输入文本长度'
        )
    if len(valid) < len(result):
        logger.warning('过滤了 %d 个非 dict 元素', len(result) - len(valid))

    token_usage = {
        'prompt_tokens': getattr(response.usage, 'prompt_tokens', 0) or 0,
        'completion_tokens': getattr(response.usage, 'completion_tokens', 0) or 0,
        'llm_calls': 1,
    }
    return valid, token_usage


# ---------------------------------------------------------------------------
# 关键词过滤 —— 定位资质要求相关段落
# ---------------------------------------------------------------------------

# 用于定位资质要求表格 / 段落的关键词（基于 94 招标 + 47 采购共 141 份样本分析提炼）
_KEYWORDS = [
    # 章节标题（招标/采购公告标准结构）
    '通用资格要求', '专用资格要求',
    # 招标公告术语
    '投标人资格', '投标人要求', '投标人类别',
    # 采购公告术语（竞争性谈判）
    '应答人资格', '应答人类别',
    # 通用招标术语
    '资格要求', '资质要求',
    # 资质表定位列头
    '分标编号', '分标名称',
    # xlsx 专用资格表高频词（投标人/应答人类别）
    '制造商', '代理商', '集货商',
    # 业绩类（95% / 30% / 25%）
    '销售业绩', '业绩要求', '合同业绩', '供货业绩',
    # 许可证 / 认证类
    '入网许可', '生产许可', '型式试验', '3C认证', 'CCC认证', '产品认证',
    # 报告类（85% / 50%）
    '检测报告', '鉴定报告',
    # 代理授权
    '授权书',
]


def _extract_relevant_sections(text, context_chars=4000):
    """在全文中搜索关键词，返回关键词前后 context_chars 字符的合并片段。

    如果未命中任何关键词，返回原文（交给调用方截断）。
    """
    if not text:
        return text

    # 收集所有命中位置
    hits = []  # [(start, end), ...]
    for kw in _KEYWORDS:
        for m in re.finditer(re.escape(kw), text):
            left = max(0, m.start() - context_chars)
            right = min(len(text), m.end() + context_chars)
            hits.append((left, right))

    if not hits:
        logger.info('未命中任何关键词，使用原文')
        return text

    # 按起始位置排序并合并重叠区间
    hits.sort()
    merged = [hits[0]]
    for s, e in hits[1:]:
        if s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))

    # 拼接片段
    sections = []
    for s, e in merged:
        prefix = '...' if s > 0 else ''
        suffix = '...' if e < len(text) else ''
        sections.append(f'{prefix}{text[s:e]}{suffix}')

    result = '\n\n'.join(sections)
    logger.info('关键词命中 %d 处，合并为 %d 段，共 %d 字符（原文 %d）',
                len(hits), len(merged), len(result), len(text))
    return result


# ---------------------------------------------------------------------------
# 分块 + 合并
# ---------------------------------------------------------------------------

_REQ_FIELDS = [
    'lot_code', 'material_name', 'contract_package',
    'bidder_type', 'bidder_requirement', 'performance_requirement',
    'license_requirement', 'test_report_requirement',
    'qualification_requirement', 'other_requirement',
]


def _detect_tabular(text, substr_len=30, min_repeat=10):
    """检测文本是否为高重复度表格结构。

    非重叠采样每 substr_len 字符抽一段，若最常见子串出现 ≥ min_repeat 次，
    判定为"高度同构的大表"（lite LLM 容易推理退化/超时）。

    阈值选择（基于实测）：
    - 成功公告 032602（正常附表）: 30 字符 top1 ~4-6 次
    - 失败公告 132602（471 行重复表）: 30 字符 top1 ~15 次
    """
    if len(text) < substr_len * min_repeat:
        return False
    cnt = collections.Counter()
    for i in range(0, len(text) - substr_len, substr_len):
        cnt[text[i:i + substr_len]] += 1
    top = cnt.most_common(1)
    return bool(top and top[0][1] >= min_repeat)


def _split_chunks(text, chunk_size, overlap=800, max_rows_tabular=50):
    """将文本分块。

    检测到高重复表格结构时按行切（每块 max_rows_tabular 行 + 前 3 行表头前缀），
    避免 lite LLM 在重复 token 序列上推理退化；
    普通文本按 chunk_size 字符切（保持原有行为）。
    """
    if len(text) <= chunk_size:
        return [text]

    if _detect_tabular(text):
        return _split_chunks_by_rows(text, max_rows_tabular)

    # 普通文本：按字符切，在换行处对齐
    chunks = []
    start = 0
    while start < len(text):
        end = start + chunk_size
        if end >= len(text):
            chunks.append(text[start:])
            break
        cut = text.rfind('\n', start + chunk_size - overlap, end + 200)
        if cut <= start:
            cut = end
        chunks.append(text[start:cut])
        start = max(start + 1, cut - overlap)
    return chunks


def _split_chunks_by_rows(text, max_rows, header_rows=3):
    """按行数分块，每块前缀 header_rows 行作为表头（LLM 需要知道列含义）。

    块 0  = lines[0:header_rows] + lines[header_rows : header_rows+max_rows]
    块 1  = lines[0:header_rows] + lines[header_rows+max_rows : header_rows+2*max_rows]
    ...
    """
    lines = text.split('\n')
    if len(lines) <= max_rows + header_rows:
        return [text]

    header_rows = min(header_rows, len(lines) // 20)  # 不超过 5%
    header = '\n'.join(lines[:header_rows])
    body_lines = lines[header_rows:]

    chunks = []
    for i in range(0, len(body_lines), max_rows):
        block_body = '\n'.join(body_lines[i:i + max_rows])
        if not block_body.strip():
            continue
        if header:
            chunks.append(header + '\n' + block_body)
        else:
            chunks.append(block_body)

    logger.info('高重复表格按行分块：%d 行 / %d 行头部 → %d 块',
                len(lines), header_rows, len(chunks))
    return chunks


def _merge_requirements(all_results):
    """多块分析结果按 lot_code 去重合并，每个字段保留最长的非空值。"""
    merged = {}  # lot_code -> dict
    for req in all_results:
        key = req.get('lot_code', '').strip()
        if not key:
            key = req.get('material_name', '').strip() or '未知'
        if key not in merged:
            merged[key] = {f: '' for f in _REQ_FIELDS}
        existing = merged[key]
        for f in _REQ_FIELDS:
            new_val = str(req.get(f, '')).strip()
            old_val = str(existing.get(f, '')).strip()
            # 保留更长的内容（更完整）
            if len(new_val) > len(old_val):
                existing[f] = new_val
    return list(merged.values())


def _text_from_scan_cache(notice):
    """尝试从 NoticeScanCache 获取已缓存的文本，避免重复解压 ZIP。

    Returns:
        str | None: 拼接后的文本，无缓存则返回 None
    """
    try:
        from app.models import NoticeScanCache
        cache = NoticeScanCache.query.filter_by(
            notice_id=notice.id, scan_status='done'
        ).first()
    except Exception:
        return None

    if not cache or (not cache.chapter1_text and not cache.appendix_text):
        return None

    if cache.chapter1_text:
        parts = [cache.chapter1_text]
        # docx 附表文本（第4章之后的分标清单/专用资格要求表等）
        if cache.appendix_text:
            parts.append(f'\n--- docx 附表 ---\n{cache.appendix_text}')
    else:
        # chapter1_text 为空：docx 使用了非“第X章”格式，全文落入 appendix_text
        logger.info('公告 %s chapter1_text 为空，改用 appendix_text 作为主文本', notice.project_code)
        parts = [cache.appendix_text]

    # 附件内容：xlsx 结构化 sheets + 内嵌 docx/pdf/doc/txt 文本
    if cache.attachment_xlsx_content:
        try:
            attachments = json.loads(cache.attachment_xlsx_content)
            for att in attachments:
                att_name = att.get('name', '')
                att_kind = att.get('kind', '')
                header = f'\n--- 附件: {att_name}'
                if att_kind:
                    header += f' (type={att_kind})'
                header += ' ---'
                parts.append(header)
                # xlsx 结构化
                sheets = att.get('sheets') or {}
                for sheet_name, rows in sheets.items():
                    parts.append(f'=== Sheet: {sheet_name} ===')
                    for row in rows:
                        parts.append('\t'.join(str(c) for c in row))
                # 文本类（内嵌 docx/pdf/doc/txt/csv）
                att_text = att.get('text')
                if att_text:
                    parts.append(att_text)
        except (json.JSONDecodeError, TypeError):
            pass

    text = '\n'.join(parts)
    logger.info('从扫描缓存获取文本 %d 字符（公告 %s）', len(text), notice.project_code)
    return text


def analyze_notice(notice, llm_config, on_progress=None, pre_extracted_text=None):
    """分析公告文档，返回 (资质要求列表, token_usage_dict)

    Args:
        notice: Notice 对象（需有 file_path, notice_id 属性）
        llm_config: dict with api_key, base_url, model
        on_progress: 可选回调 fn(step: str, pct: int)，用于异步任务进度推送
        pre_extracted_text: 外层已提取好的文本（可选）。传入后跳过内部 DB 查询，
            让调用方能在 LLM 长时间调用之前释放 DB 连接。

    Returns:
        tuple: (list[dict], dict) — 资质要求列表 + token 用量
            token_usage_dict: {'prompt_tokens': int, 'completion_tokens': int, 'llm_calls': int}
    """
    def _progress(step, pct):
        if on_progress:
            try:
                on_progress(step, pct)
            except Exception as e:
                logger.warning('on_progress 回调异常: %s', e)

    total_usage = {'prompt_tokens': 0, 'completion_tokens': 0, 'llm_calls': 0}

    _progress('提取文档文本...', 10)

    if pre_extracted_text is not None:
        text = pre_extracted_text
    else:
        # 优先使用扫描缓存（避免重复解压 ZIP）
        text = _text_from_scan_cache(notice)
        if not text:
            # 回退：从 ZIP 重新提取
            text = extract_notice_text(notice.file_path, max_chars=200000)
    if not text:
        raise ValueError('无法从公告文件中提取文本内容')

    logger.info('公告 %s 提取文本 %d 字符', notice.notice_id, len(text))
    _progress('定位资质要求段落...', 25)

    # 第二步：关键词定位，只取相关段落
    context_chars = llm_config.get('context_chars', 3000)
    filtered = _extract_relevant_sections(text, context_chars=context_chars)

    # 第三步：分块分析
    max_chars = llm_config.get('max_chars', 30000)
    max_rows_tabular = llm_config.get('max_rows_tabular', 50)
    chunks = _split_chunks(filtered, max_chars, max_rows_tabular=max_rows_tabular)

    if len(chunks) == 1:
        # 单块，直接分析
        logger.info('公告 %s 单块送入 LLM %d 字符', notice.notice_id, len(chunks[0]))
        _progress('AI 分析中...', 40)
        requirements, chunk_usage = analyze_with_llm(chunks[0], llm_config)
        total_usage['prompt_tokens'] += chunk_usage['prompt_tokens']
        total_usage['completion_tokens'] += chunk_usage['completion_tokens']
        total_usage['llm_calls'] += chunk_usage['llm_calls']
        _progress('整理结果...', 90)
    else:
        # 多块，并发分析后合并（ThreadPoolExecutor + Semaphore 限流）
        # LLM 调用是 I/O 密集，线程池即可（不必 async）；瓶颈在生成 token
        # 预期：串行 N × 单块耗时 → 并发 ≈ ceil(N/max_concurrent) × 单块耗时
        chunk_retry = llm_config.get('chunk_retry', 1)
        max_concurrent = max(1, int(llm_config.get('max_concurrent', 8)))
        logger.info('公告 %s 分 %d 块分析（总 %d 字符），并发 %d',
                    notice.notice_id, len(chunks), len(filtered), max_concurrent)
        all_results = []
        semaphore = threading.Semaphore(max_concurrent)

        def _analyze_one(idx, chunk_text):
            """单块分析（含重试）。返回 (idx, partial, usage, err)。"""
            with semaphore:
                last_err = None
                for attempt in range(chunk_retry + 1):
                    try:
                        partial, usage = analyze_with_llm(chunk_text, llm_config)
                        logger.info('第 %d 块返回 %d 条记录%s',
                                    idx + 1, len(partial),
                                    '（重试成功）' if attempt > 0 else '')
                        return idx, partial, usage, None
                    except Exception as ex:
                        last_err = ex
                        if attempt < chunk_retry:
                            logger.warning('第 %d 块第 %d 次失败: %s，10s 后重试',
                                           idx + 1, attempt + 1, ex)
                            time.sleep(10)
                        else:
                            logger.warning('第 %d 块最终失败（共 %d 次）: %s',
                                           idx + 1, attempt + 1, ex)
                return idx, None, None, last_err

        completed = 0
        failed = 0
        with ThreadPoolExecutor(max_workers=max_concurrent) as executor:
            futures = {
                executor.submit(_analyze_one, i, c): i for i, c in enumerate(chunks)
            }
            for fut in as_completed(futures):
                i, partial, usage, err = fut.result()
                completed += 1
                # 40% → 85% 按完成数线性
                pct = 40 + int((completed / len(chunks)) * 45)
                _progress('AI 分析进度 {}/{}'.format(completed, len(chunks)), pct)
                if err is not None:
                    failed += 1
                    continue
                all_results.extend(partial)
                total_usage['prompt_tokens'] += usage['prompt_tokens']
                total_usage['completion_tokens'] += usage['completion_tokens']
                total_usage['llm_calls'] += usage['llm_calls']

        if failed:
            logger.warning('公告 %s 并发分析完成：成功 %d / %d 块，失败 %d 块',
                           notice.notice_id, completed - failed, len(chunks), failed)
        if not all_results:
            raise ValueError('所有分块分析均失败')
        _progress('合并多块结果...', 88)
        requirements = _merge_requirements(all_results)
        logger.info('合并去重: %d 条原始记录 -> %d 条',
                    len(all_results), len(requirements))

    _progress('分析完成', 95)
    logger.info('公告 %s 分析完成，共 %d 个分标 (LLM %d 次, 输入 %d, 输出 %d token)',
                notice.notice_id, len(requirements),
                total_usage['llm_calls'], total_usage['prompt_tokens'],
                total_usage['completion_tokens'])
    return requirements, total_usage
