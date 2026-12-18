"""
公告 ZIP 文件内容提取

从公告 ZIP 文件中提取 docx 和 xlsx 原始字节数据，
处理嵌套 ZIP、中文文件名编码修复等问题。
复用 utils/zip_helpers.py 中的底层工具。

内嵌对象支持
------------
docx/doc 里常见的内嵌对象通过 OLE 包装（Package / Ole10Native 流），
内层可能是 xlsx、docx、pdf、zip、rar、7z 等任意文件。这里通过
``app.utils.embed_extract.list_embeddings + extract_embedding`` 取得
真实 payload，再按扩展名路由：

- ``.xlsx/.xls``  → 加入 ``attachment_xlsx``，由 scanner 结构化入库
- ``.docx/.doc``  → 提取正文文本，写入 ``embedded_texts``
- ``.pdf``        → 提取正文文本（PyMuPDF 优先，回退 pdfplumber）
- ``.zip/.rar/.7z`` → 递归展开内部文件（深度上限 2）

预算：单文档文本上限 ``_SINGLE_EMBED_TEXT_LIMIT``，累计上限
``_TOTAL_EMBED_TEXT_LIMIT``，超出截断并记 log。避免 LLM 输入爆表。
"""

import io
import logging
import os
import re
import struct
import zipfile

from app.utils.embed_extract import extract_embedding, list_embeddings
from app.utils.zip_helpers import fix_zip_filename, read_zip_entry

logger = logging.getLogger(__name__)

# 内嵌文本预算（字符数，非字节）
_SINGLE_EMBED_TEXT_LIMIT = 50000       # 单个内嵌文档文本上限
_TOTAL_EMBED_TEXT_LIMIT = 300000       # 全部内嵌文本累计上限
_MAX_ARCHIVE_DEPTH = 2                 # 归档类内嵌的递归深度上限

# 公告正文 docx 择优关键词（按文件名判断，防止误选 ECP 操作提示等辅助文档）
_DOCX_PRIMARY_KEYWORDS = (
    '招标公告', '采购公告', '谈判公告', '询价公告', '竞价公告',
    '磋商公告', '邀请公告', '变更公告', '澄清', '答疑', '废标',
    '中标', '成交', '结果公告',
)
_DOCX_AUXILIARY_KEYWORDS = (
    '温馨提示', '操作提示', '操作说明', '操作指南', '操作手册',
    '使用说明', '使用指南', '用户手册', '帮助', 'ECP', 'ecp',
)


def _docx_priority(name):
    """按文件名判断 docx 优先级：主公告 > 普通 > 辅助文档。

    命中主公告关键词返回 10；命中辅助文档关键词返回 -10；其它返回 0。
    用于在多份 docx 共存时择优选为 ``result['docx_data']``。
    """
    if not name:
        return 0
    for kw in _DOCX_PRIMARY_KEYWORDS:
        if kw in name:
            return 10
    for kw in _DOCX_AUXILIARY_KEYWORDS:
        if kw in name:
            return -10
    return 0


def _maybe_set_primary_docx(basename, data, result):
    """按优先级择优写入 result['docx_data']。

    规则：
    - 首次遇到 docx：直接写入。
    - 已有 docx：仅当新 docx 优先级严格更高时才覆盖（相同优先级保留先到先得）。
    """
    prio = _docx_priority(basename)
    cur_prio = result.get('_docx_priority')
    if result.get('docx_data') is None or cur_prio is None or prio > cur_prio:
        result['docx_data'] = data
        result['_docx_name'] = basename
        result['_docx_priority'] = prio


def extract_notice_files(zip_path):
    """从公告 ZIP 文件中提取所有文件内容。

    Returns:
        dict with keys:
            - docx_data: bytes | None  (公告正文 docx)
            - goods_xlsx_data: bytes | None  (货物清单 xlsx)
            - attachment_xlsx: list[dict]  (附件 xlsx，每项含 name, data)
            - bond_xlsx_data: bytes | None  (保证金 xlsx)
            - embedded_texts: list[dict]  (内嵌 docx/pdf/doc 等文本)
    """
    result = {
        'docx_data': None,
        'goods_xlsx_data': None,
        'attachment_xlsx': [],
        'bond_xlsx_data': None,
        'bidder_code_map': {},   # {letter -> description} parsed from .doc notes
        'embedded_texts': [],    # 内嵌 docx/pdf/doc 等文本
        '_embed_text_used': 0,   # 内部：已使用的文本字符数（预算计数）
    }

    try:
        with zipfile.ZipFile(zip_path) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                name = fix_zip_filename(info.filename)
                basename = name.rsplit('/', 1)[-1] if '/' in name else name
                lower = basename.lower()

                data = read_zip_entry(zf, info)
                if data is None:
                    logger.warning('无法读取 ZIP 条目: %s', name)
                    continue

                if lower.endswith('.zip'):
                    # 嵌套 ZIP —— 递归提取
                    _extract_nested_zip(data, basename, result)
                elif lower.endswith('.docx'):
                    _maybe_set_primary_docx(basename, data, result)
                    _extract_embedded_from_docx(data, basename, result)
                elif lower.endswith('.doc'):
                    # 旧版 Word（OLE）：提取嵌入 xlsx + 投标人类别代码定义
                    _extract_embedded_from_doc(data, basename, result)
                    code_map = _extract_bidder_code_map_from_doc(data)
                    if code_map:
                        result['bidder_code_map'].update(code_map)
                elif lower.endswith('.xlsx'):
                    _classify_xlsx(basename, data, result)

    except Exception as e:
        logger.error('打开公告 ZIP 失败 %s: %s', zip_path, e)

    return result


def _extract_nested_zip(data, parent_name, result):
    """从嵌套 ZIP 中提取 docx 和附件 xlsx。"""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as nzf:
            for info in nzf.infolist():
                if info.is_dir():
                    continue
                name = fix_zip_filename(info.filename)
                basename = name.rsplit('/', 1)[-1] if '/' in name else name
                lower = basename.lower()

                inner_data = read_zip_entry(nzf, info)
                if inner_data is None:
                    continue

                if lower.endswith('.docx'):
                    _maybe_set_primary_docx(basename, inner_data, result)
                    _extract_embedded_from_docx(inner_data, basename, result)
                elif lower.endswith('.doc'):
                    _extract_embedded_from_doc(inner_data, basename, result)
                    code_map = _extract_bidder_code_map_from_doc(inner_data)
                    if code_map:
                        result['bidder_code_map'].update(code_map)
                elif lower.endswith('.xlsx'):
                    _classify_xlsx(basename, inner_data, result)
                elif lower.endswith('.zip'):
                    # 三层嵌套较罕见，但也支持
                    _extract_nested_zip(inner_data, basename, result)

    except Exception as e:
        logger.warning('嵌套 ZIP 读取失败 (%s): %s', parent_name, e)


def _extract_embedded_from_docx(data, docx_name, result):
    """从 .docx 中提取所有内嵌对象（xlsx/docx/pdf/zip/rar/7z 等）。

    经由 ``list_embeddings`` 识别真实类型（``extract_embedding`` 已会
    自动解开 OLE 的 Package/Ole10Native 包装），随后交给
    ``_route_embedded`` 分类处理：xlsx 直接入 attachment_xlsx，文本类
    做文本提取，归档类递归展开。
    """
    try:
        embeds = list_embeddings(data, docx_name)
    except Exception as e:
        logger.debug('列出 .docx 内嵌对象失败 (%s): %s', docx_name, e)
        return

    for emb in embeds:
        emb_name = emb.get('name') or ''
        internal_path = emb.get('internal_path')
        if not internal_path:
            continue

        try:
            payload = extract_embedding(data, internal_path)
        except Exception:
            continue
        if not payload:
            continue

        ext = os.path.splitext(emb_name)[1].lower()
        display = f'{docx_name} :: {emb_name}'
        _route_embedded(ext, payload, display, result, depth=0)


def _route_embedded(ext, payload, display_name, result, depth=0):
    """按扩展名将内嵌 payload 路由到合适的消费逻辑。"""
    if not payload:
        return

    if ext in ('.xlsx', '.xls'):
        # xlsx 直接进 attachment_xlsx；.xls 后续 openpyxl 打不开则
        # 在 scanner._serialize_attachment_xlsx 里会静默跳过
        if ext == '.xlsx' and not _is_valid_zip_bytes(payload):
            logger.debug('跳过非 ZIP 结构的 xlsx 内嵌: %s', display_name)
            return
        logger.info('内嵌 xlsx 入库: %s (%d bytes)', display_name, len(payload))
        _classify_xlsx(_basename_for_display(display_name), payload, result)
        return

    if ext == '.docx':
        text = _extract_text_docx(payload)
        if text:
            _add_embedded_text(display_name, 'docx', text, result)
        return

    if ext in ('.doc', '.wps'):
        text = _extract_text_doc(payload)
        if text:
            _add_embedded_text(display_name, 'doc', text, result)
        return

    if ext == '.pdf':
        text = _extract_text_pdf(payload)
        if text:
            _add_embedded_text(display_name, 'pdf', text, result)
        return

    if ext in ('.zip', '.rar', '.7z'):
        if depth >= _MAX_ARCHIVE_DEPTH:
            logger.info('内嵌归档深度达上限，跳过 %s', display_name)
            return
        _extract_from_archive(ext, payload, display_name, result, depth + 1)
        return

    if ext in ('.txt', '.csv'):
        try:
            text = payload.decode('utf-8', errors='replace')
        except Exception:
            text = payload.decode('gbk', errors='replace')
        if text:
            _add_embedded_text(display_name, ext.lstrip('.'), text, result)
        return

    logger.debug('内嵌类型未覆盖，跳过: %s (ext=%s size=%d)',
                 display_name, ext, len(payload))


def _basename_for_display(display_name):
    """从 'parent :: inner.xlsx' 取 inner.xlsx，便于 _classify_xlsx 判断。"""
    return display_name.rsplit(' :: ', 1)[-1]


def _add_embedded_text(name, kind, text, result):
    """按预算追加内嵌文本条目，超限时截断并记录。"""
    if not text:
        return
    used = result.get('_embed_text_used', 0)
    if used >= _TOTAL_EMBED_TEXT_LIMIT:
        logger.info('内嵌文本累计预算已满，跳过 %s', name)
        return
    remaining = _TOTAL_EMBED_TEXT_LIMIT - used
    take = min(_SINGLE_EMBED_TEXT_LIMIT, remaining, len(text))
    snippet = text[:take]
    truncated = take < len(text)
    if truncated:
        snippet += f'\n...(截断，原文共 {len(text)} 字符)'
    result.setdefault('embedded_texts', []).append({
        'name': name,
        'kind': kind,
        'text': snippet,
    })
    result['_embed_text_used'] = used + take
    logger.info('内嵌文本入库: %s (kind=%s, %d chars%s, 累计 %d/%d)',
                name, kind, take, ' 截断' if truncated else '',
                result['_embed_text_used'], _TOTAL_EMBED_TEXT_LIMIT)


# ---------------------------------------------------------------------------
# 文本提取器
# ---------------------------------------------------------------------------

def _extract_text_docx(data):
    """提取 .docx 正文段落 + 表格文本。"""
    try:
        from docx import Document
    except ImportError:
        return ''
    try:
        doc = Document(io.BytesIO(data))
    except Exception as e:
        logger.debug('内嵌 docx 解析失败: %s', e)
        return ''

    lines = []
    for p in doc.paragraphs:
        t = (p.text or '').strip()
        if t:
            lines.append(t)
    for t in doc.tables:
        for row in t.rows:
            cells = [(c.text or '').strip() for c in row.cells]
            if any(cells):
                lines.append('\t'.join(cells))
    return '\n'.join(lines)


def _extract_text_pdf(data):
    """提取 .pdf 文本，优先 PyMuPDF，回退 pdfplumber。"""
    try:
        import fitz  # PyMuPDF
        with fitz.open(stream=data, filetype='pdf') as doc:
            return '\n'.join(page.get_text() for page in doc)
    except ImportError:
        pass
    except Exception as e:
        logger.debug('PyMuPDF 解析 pdf 失败: %s', e)
    try:
        import pdfplumber
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            parts = []
            for page in pdf.pages:
                parts.append(page.extract_text() or '')
            return '\n'.join(parts)
    except Exception as e:
        logger.debug('pdfplumber 解析 pdf 失败: %s', e)
        return ''


def _extract_text_doc(data):
    """粗提取 .doc/.wps 文本（从 OLE WordDocument 流过滤控制字符）。"""
    try:
        import olefile
    except ImportError:
        return ''
    try:
        if not olefile.isOleFile(data):
            return ''
        ole = olefile.OleFileIO(io.BytesIO(data))
    except Exception:
        return ''
    try:
        if not ole.exists('WordDocument'):
            return ''
        raw = ole.openstream('WordDocument').read()
    finally:
        ole.close()

    text = raw.decode('utf-16-le', errors='ignore')
    cleaned = []
    for ch in text:
        cp = ord(ch)
        if (0x20 <= cp <= 0x7E) or (0x4E00 <= cp <= 0x9FFF) or ch in '\n\r\t（）：；，。、':
            cleaned.append(ch)
        else:
            cleaned.append(' ')
    return re.sub(r' {3,}', ' ', ''.join(cleaned))


# ---------------------------------------------------------------------------
# 归档类展开
# ---------------------------------------------------------------------------

def _extract_from_archive(ext, data, display_name, result, depth):
    """展开 zip/rar/7z 内嵌归档，逐个成员递归 _route_embedded。"""
    if ext == '.zip':
        _iter_zip_members(data, display_name, result, depth)
        return
    if ext == '.7z':
        try:
            import py7zr
        except ImportError:
            logger.info('py7zr 未安装，跳过 .7z 内嵌展开: %s', display_name)
            return
        try:
            with py7zr.SevenZipFile(io.BytesIO(data), mode='r') as zf:
                try:
                    members = zf.readall() or {}
                except Exception as e:
                    logger.debug('.7z readall 失败 %s: %s', display_name, e)
                    return
                for name, bio in members.items():
                    try:
                        inner = bio.read() if hasattr(bio, 'read') else bio
                    except Exception:
                        continue
                    if not inner:
                        continue
                    sub_ext = os.path.splitext(name)[1].lower()
                    _route_embedded(sub_ext, inner,
                                    f'{display_name}/{name}', result, depth)
        except Exception as e:
            logger.debug('展开 .7z 失败 %s: %s', display_name, e)
        return
    if ext == '.rar':
        try:
            import rarfile
        except ImportError:
            logger.info('rarfile 未安装，跳过 .rar 内嵌展开: %s', display_name)
            return
        try:
            with rarfile.RarFile(io.BytesIO(data)) as rf:
                for info in rf.infolist():
                    if info.isdir():
                        continue
                    try:
                        inner = rf.read(info)
                    except Exception:
                        continue
                    if not inner:
                        continue
                    name = info.filename
                    sub_ext = os.path.splitext(name)[1].lower()
                    _route_embedded(sub_ext, inner,
                                    f'{display_name}/{name}', result, depth)
        except Exception as e:
            logger.debug('展开 .rar 失败 %s: %s', display_name, e)


def _iter_zip_members(data, display_name, result, depth):
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except Exception as e:
        logger.debug('展开 .zip 失败 %s: %s', display_name, e)
        return
    try:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = fix_zip_filename(info.filename)
            basename = name.rsplit('/', 1)[-1] if '/' in name else name
            inner = read_zip_entry(zf, info)
            if not inner:
                continue
            sub_ext = os.path.splitext(basename)[1].lower()
            _route_embedded(sub_ext, inner,
                            f'{display_name}/{name}', result, depth)
    finally:
        zf.close()


def _normalize_embedded_excel_bytes(data):
    """将内嵌对象归一为可解析的 xlsx(zip) 字节。"""
    if _is_valid_zip_bytes(data):
        return data

    try:
        import olefile
    except ImportError:
        return None

    try:
        ole = olefile.OleFileIO(io.BytesIO(data))
    except Exception:
        return None

    try:
        entries = ole.listdir(streams=True, storages=False)

        # Ole10Native 流
        for entry in entries:
            stream_name = entry[-1]
            sname_lower = stream_name.lower()
            if '\x01ole10native' not in sname_lower and 'ole10native' not in sname_lower:
                continue
            try:
                raw = ole.openstream(entry).read()
            except Exception:
                continue
            _, payload = _parse_ole10native(raw)
            if payload and _is_valid_zip_bytes(payload):
                return payload

        # package/CONTENTS 流（常见于 OOXML 内嵌对象）
        for entry in entries:
            sname_lower = entry[-1].lower()
            if sname_lower not in ('package', 'contents'):
                continue
            try:
                raw = ole.openstream(entry).read()
            except Exception:
                continue
            if _is_valid_zip_bytes(raw):
                return raw
            pk_idx = raw.find(b'PK\x03\x04')
            if pk_idx >= 0:
                payload = raw[pk_idx:]
                if _is_valid_zip_bytes(payload):
                    return payload
    finally:
        ole.close()

    return None


def _is_valid_zip_bytes(data):
    """判断字节是否为可读取的 ZIP。"""
    if not data or len(data) < 4:
        return False
    if not data.startswith(b'PK\x03\x04'):
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(data)):
            return True
    except Exception:
        return False


def _extract_embedded_from_doc(data, doc_name, result):
    """
    从 .doc（OLE Compound Document）中提取嵌入的 xlsx 文件。

    Word 里内嵌的 xlsx 通过 OLE Ole10Native 流存储，流内含原始文件字节。
    格式：TotalSize(4) + Type(2) + FileName(\0) + FilePath(\0) + Reserved(4) + DataSize(4) + Data
    """
    try:
        import olefile
    except ImportError:
        logger.warning('olefile 未安装，跳过 .doc 嵌入对象提取: %s', doc_name)
        return

    try:
        ole = olefile.OleFileIO(io.BytesIO(data))
    except Exception as e:
        logger.warning('无法解析 .doc OLE 文件 %s: %s', doc_name, e)
        return

    try:
        obj_idx = 0
        for entry in ole.listdir(streams=True, storages=False):
            stream_name = entry[-1]
            sname_lower = stream_name.lower()

            # 支持两种嵌入格式:
            # 1. Ole10Native 流（含 Ole10Native 头部 + 文件名 + 数据）
            # 2. package 流（直接存储 xlsx 字节，无头部）
            is_ole10 = '\x01ole10native' in sname_lower or 'ole10native' in sname_lower
            is_package = sname_lower == 'package'

            if not is_ole10 and not is_package:
                continue
            try:
                raw = ole.openstream(entry).read()
            except Exception:
                continue

            if is_package:
                # package 流：直接是 xlsx 字节，以 PK 开头
                if not raw.startswith(b'PK\x03\x04'):
                    # 尝试找 PK 魔数偄罪列
                    pk_idx = raw.find(b'PK\x03\x04')
                    if pk_idx < 0:
                        continue
                    raw = raw[pk_idx:]
                emb_data = raw
                obj_idx += 1
                filename = f'embedded_{obj_idx}_from_{doc_name}.xlsx'
            else:
                # Ole10Native 流：含文件名 + 数据的结构化头部
                filename, emb_data = _parse_ole10native(raw)
                if emb_data is None:
                    continue
                lower_fn = (filename or '').lower()
                if not lower_fn.endswith('.xlsx') and not lower_fn.endswith('.xls'):
                    continue

            # 验证是否为合法 ZIP
            try:
                zipfile.ZipFile(io.BytesIO(emb_data))
            except Exception:
                continue

            embed_name = filename or f'embedded_{obj_idx}_from_{doc_name}.xlsx'
            logger.info('从 .doc 提取嵌入 xlsx: %s (%d bytes)', embed_name, len(emb_data))
            _classify_xlsx(embed_name, emb_data, result)
    finally:
        ole.close()


def _extract_bidder_code_map_from_doc(data):
    """
    从 .doc OLE 文件的 WordDocument 流中提取投标人类别代码定义。

    常见格式（UTF-16LE）：
        注1.投标人类别：
        A仅接受制造商投标：...
        B接受制造商或代理商投标：...

    Returns:
        dict: {'字母' -> '完整描述'}, 如 {'A': '仅接受制造商投标：...'}
    """
    try:
        import olefile
        ole = olefile.OleFileIO(io.BytesIO(data))
    except Exception:
        return {}

    try:
        if not ole.exists('WordDocument'):
            return {}
        raw = ole.openstream('WordDocument').read()
    finally:
        ole.close()

    # 解码为 UTF-16LE，过滤为可读字符
    text = raw.decode('utf-16-le', errors='ignore')
    cleaned = []
    for ch in text:
        cp = ord(ch)
        if (0x20 <= cp <= 0x7E) or (0x4E00 <= cp <= 0x9FFF) or ch in '\n\r\t（）：；，。、':
            cleaned.append(ch)
        else:
            cleaned.append(' ')
    clean_text = re.sub(r' {3,}', ' ', ''.join(cleaned))

    # 找到“投标人类别”说明段
    idx = clean_text.find('投标人类别')
    if idx < 0:
        return {}
    section = clean_text[idx:idx + 2000]  # 取足够大的窗口

    # 匹配格式：单字母（行首 or 空格后）+ 中文描述
    # 示例： "A仅接受制造商投标：..."
    NL = r'[^\r\n]'
    pattern = re.compile(
        r'(?:^|[\r\n \t])'   # 行首或空白
        r'([A-Z])'            # 单字母代码
        r'(' + NL + r'{4,120})'  # 描述文字（同行，长度限制）
    )
    code_map = {}
    for m in pattern.finditer(section):
        letter = m.group(1)
        desc = m.group(2).strip()
        # 过滤掉明显不是类别定义的行（如纯 ASCII 内容、数字开头等）
        if not any('一' <= c <= '鿿' for c in desc[:6]):
            continue
        if '投标' not in desc and '应答' not in desc:
            continue
        code_map[letter] = desc

    if code_map:
        logger.info('从 .doc 提取投标人类别代码定义: %s', list(code_map.keys()))
    return code_map


def _parse_ole10native(raw):
    """
    解析 Ole10Native 流，返回 (filename, data)。
    格式: TotalSize(4) + Type(2) + FileName(\0) + FilePath(\0) + Reserved(4) + DataSize(4) + Data
    """
    if len(raw) < 10:
        return None, None
    pos = 6  # 跳过 TotalSize(4) + Type(2)

    # FileName (null-terminated ANSI)
    end = raw.find(b'\x00', pos)
    if end < 0:
        return None, None
    try:
        filename = raw[pos:end].decode('mbcs', errors='replace').strip()
    except Exception:
        filename = raw[pos:end].decode('latin-1', errors='replace').strip()
    pos = end + 1

    # FilePath (null-terminated ANSI)
    end = raw.find(b'\x00', pos)
    if end < 0:
        return None, None
    pos = end + 1

    # Reserved (4 bytes)
    pos += 4
    if pos + 4 > len(raw):
        return None, None

    # DataSize (4 bytes, little-endian)
    data_size = struct.unpack_from('<I', raw, pos)[0]
    pos += 4

    if data_size == 0 or pos + data_size > len(raw):
        # 可能有 TempPath 字段在 DataSize 之前（部分 Word 版本）
        # 回退：直接搜索 PK 魔数
        pk_idx = raw.find(b'PK\x03\x04')
        if pk_idx < 0:
            return filename or None, None
        return filename or None, raw[pk_idx:]

    return filename or None, raw[pos:pos + data_size]


def _classify_xlsx(basename, data, result):
    """根据文件名关键词分类 xlsx 文件。"""
    if '货物清单' in basename:
        result['goods_xlsx_data'] = data
    elif '保证金' in basename:
        result['bond_xlsx_data'] = data
    else:
        # 其他 xlsx 视为附件（如"招标公告附件.xlsx"、"限价表.xlsx"等）
        result['attachment_xlsx'].append({
            'name': basename,
            'data': data,
        })
