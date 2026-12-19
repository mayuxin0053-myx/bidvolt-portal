"""
文档解析服务

支持三种引擎（通过 config.toml [parser].engine 配置）：
  pymupdf        - 轻量级，纯 CPU，使用 PyMuPDF 提取文本 + pdfplumber 提取表格
  docling        - 本地 Docling，表格识别精度最高，需要较大内存/GPU
  docling-remote - 远程 Docling API 服务，本机仅做 HTTP 调用

文档类型与处理库：
  PDF            - PyMuPDF (fitz) + pdfplumber
  DOCX           - python-docx
  DOC            - olefile 提取文本流
  PPTX           - python-pptx
  PPT            - olefile
  XLSX           - openpyxl
  XLS            - xlrd 或 olefile
  WPS/ET/DPS     - 先尝试 OOXML 兼容解析，失败则跳过

统一接口: parse_document(file_path) -> dict
"""

import logging
from pathlib import Path

from app.config import PARSER_CONFIG

logger = logging.getLogger(__name__)


# 非 PDF 文件类型直接走专用解析器（不受引擎配置影响）
_NATIVE_PARSERS = {
    '.docx': '_parse_docx_native',
    '.doc': '_parse_docx_native',     # PyMuPDF 可打开 .doc
    '.pptx': '_parse_pptx',
    '.ppt': '_parse_pptx',
    '.xlsx': '_parse_xlsx',
    '.xls': '_parse_xlsx',
}


def parse_document(file_path: str) -> dict:
    """
    解析单个文档文件。

    支持: PDF, DOCX/DOC, PPTX/PPT, XLSX/XLS
    PDF 使用配置的引擎；其他格式走专用解析器。

    Returns:
        dict: {
            'full_markdown': str,
            'pages': list[dict],        # [{'page_no': int, 'content': str}]
            'total_pages': int,
        }
    """
    ext = Path(file_path).suffix.lower()
    engine = PARSER_CONFIG['engine']
    logger.info(f"解析文档 [{engine}]: {file_path}")

    # 非 PDF 文件走专用解析器
    if ext in _NATIVE_PARSERS:
        parser_name = _NATIVE_PARSERS[ext]
        return globals()[parser_name](file_path)

    # PDF 走配置引擎
    if engine == 'docling':
        return _parse_docling_local(file_path)
    elif engine == 'docling-remote':
        return _parse_docling_remote(file_path)
    else:
        return _parse_pymupdf(file_path)


# ============================================================
# 引擎 1: PyMuPDF (轻量级，无 GPU 依赖)
# ============================================================

def _parse_pymupdf(file_path: str) -> dict:
    """使用 PyMuPDF 提取文本，pdfplumber 辅助提取表格。"""
    ext = Path(file_path).suffix.lower()

    if ext == '.docx':
        return _parse_docx_native(file_path)

    import fitz  # PyMuPDF

    doc = fitz.open(file_path)
    pages = []
    full_parts = []

    for page_no in range(len(doc)):
        page = doc[page_no]
        text = page.get_text('text')

        # 尝试用 pdfplumber 提取该页表格
        tables_md = _extract_tables_pdfplumber(file_path, page_no)
        if tables_md:
            text += '\n\n' + tables_md

        pages.append({
            'page_no': page_no + 1,
            'content': text,
        })
        full_parts.append(text)

    doc.close()
    total_pages = len(pages)
    full_markdown = '\n\n---\n\n'.join(full_parts)

    logger.info(f"[pymupdf] 解析完成: {file_path}, {total_pages} 页")
    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': total_pages,
    }


def _extract_tables_pdfplumber(file_path: str, page_index: int) -> str:
    """使用 pdfplumber 提取单页表格，转为 Markdown 格式。"""
    try:
        import pdfplumber
    except ImportError:
        return ''

    try:
        with pdfplumber.open(file_path) as pdf:
            if page_index >= len(pdf.pages):
                return ''
            page = pdf.pages[page_index]
            tables = page.extract_tables()
            if not tables:
                return ''

            md_parts = []
            for table in tables:
                if not table or not table[0]:
                    continue
                # 构建 Markdown 表格
                header = table[0]
                md = '| ' + ' | '.join(str(c or '') for c in header) + ' |\n'
                md += '| ' + ' | '.join('---' for _ in header) + ' |\n'
                for row in table[1:]:
                    md += '| ' + ' | '.join(str(c or '') for c in row) + ' |\n'
                md_parts.append(md)
            return '\n'.join(md_parts)
    except Exception as e:
        logger.debug(f"pdfplumber 表格提取失败 page {page_index}: {e}")
        return ''


def _detect_file_format(file_path: str) -> str:
    """
    通过文件头检测实际格式。
    
    Returns:
        'zip'  - ZIP/OOXML 格式 (DOCX/XLSX/PPTX)
        'ole'  - OLE Compound Document (旧版 DOC/XLS/PPT)
        'unknown'
    """
    try:
        with open(file_path, 'rb') as f:
            header = f.read(8)
        if header[:2] == b'PK':  # ZIP 文件头
            return 'zip'
        if header[:4] == b'\xd0\xcf\x11\xe0':  # OLE 文件头
            return 'ole'
    except Exception:
        pass
    return 'unknown'


def _parse_docx_native(file_path: str) -> dict:
    """使用 python-docx 提取 DOCX 文本内容，.doc 使用 olefile。"""
    ext = Path(file_path).suffix.lower()
    fname = Path(file_path).name

    # 检测实际文件格式（防止扩展名与内容不符）
    actual_format = _detect_file_format(file_path)
    
    # .docx 扩展名但实际是 OLE 格式（旧版 DOC 改名）
    if ext == '.docx' and actual_format == 'ole':
        logger.warning(f"文件 {fname} 扩展名为 .docx 但实际是旧版 DOC 格式，尝试按 OLE 解析")
        return _parse_doc_ole(file_path)

    # .doc 旧格式：使用 olefile 提取文本流
    if ext == '.doc':
        return _parse_doc_ole(file_path)

    # .wps 格式：尝试作为 docx 解析
    if ext == '.wps':
        try:
            from docx import Document
            doc = Document(file_path)
            paragraphs = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
            full_text = '\n\n'.join(paragraphs)
            if full_text.strip():
                logger.info(f"[docx] 解析 .wps 完成: {fname}")
                return {
                    'full_markdown': full_text,
                    'pages': [{'page_no': 1, 'content': full_text}],
                    'total_pages': 1,
                }
        except Exception:
            pass
        logger.warning(f".wps 文件无法解析（可能是旧版 WPS 格式）: {fname}")
        return _empty_result()

    # .docx 标准格式
    from docx import Document

    doc = Document(file_path)
    paragraphs = []
    for para in doc.paragraphs:
        text = para.text.strip()
        if not text:
            continue
        # 简单识别标题样式
        if para.style and para.style.name and para.style.name.startswith('Heading'):
            level = para.style.name.replace('Heading', '').strip()
            try:
                level = int(level)
            except ValueError:
                level = 2
            text = '#' * min(level, 4) + ' ' + text
        paragraphs.append(text)

    # 提取表格
    for table in doc.tables:
        rows = []
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            rows.append(cells)
        if rows:
            md = _rows_to_markdown(rows)
            paragraphs.append(md)

    full_text = '\n\n'.join(paragraphs)
    logger.info(f"[docx] 解析完成: {fname}")
    return {
        'full_markdown': full_text,
        'pages': [{'page_no': 1, 'content': full_text}],
        'total_pages': 1,
    }


def _parse_doc_ole(file_path: str) -> dict:
    """解析旧版 DOC (OLE 格式) 文件。"""
    fname = Path(file_path).name
    abs_path = str(Path(file_path).resolve())

    # 方法1: 优先尝试 PyMuPDF（支持较好）
    try:
        import fitz
        doc = fitz.open(file_path)
        parts = [page.get_text('text') for page in doc]
        doc.close()
        full_text = '\n\n'.join(parts)
        if full_text.strip():
            logger.info(f"[pymupdf] 解析旧版 DOC 完成: {fname}")
            return {
                'full_markdown': full_text,
                'pages': [{'page_no': i+1, 'content': t} for i, t in enumerate(parts)],
                'total_pages': len(parts),
            }
    except Exception as e:
        logger.debug(f"PyMuPDF 解析失败: {e}")

    # 方法2: 尝试用 python-docx 打开（部分 .doc 实际是 .docx）
    try:
        from docx import Document
        doc = Document(file_path)
        paragraphs = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
        full_text = '\n\n'.join(paragraphs)
        if full_text.strip():
            logger.info(f"[docx] 解析 .doc 完成: {fname}")
            return {
                'full_markdown': full_text,
                'pages': [{'page_no': 1, 'content': full_text}],
                'total_pages': 1,
            }
    except Exception:
        pass

    # 方法3: Windows 环境使用 win32com 调用 Word 应用
    try:
        import win32com.client
        import pythoncom
        import shutil
        import tempfile
        
        # 如果文件扩展名不是 .doc，复制一份并重命名为 .doc
        open_path = abs_path
        temp_file = None
        if not abs_path.lower().endswith('.doc'):
            temp_dir = tempfile.gettempdir()
            temp_file = Path(temp_dir) / (Path(abs_path).stem + '.doc')
            shutil.copy2(abs_path, temp_file)
            open_path = str(temp_file)
        
        pythoncom.CoInitialize()
        try:
            word = win32com.client.Dispatch('Word.Application')
            word.Visible = False
            word.DisplayAlerts = False
            doc = word.Documents.Open(open_path, ReadOnly=True)
            full_text = doc.Content.Text
            doc.Close(False)
            word.Quit()
            
            # 清理临时文件
            if temp_file and temp_file.exists():
                temp_file.unlink()
            
            if full_text.strip():
                logger.info(f"[win32com] 解析旧版 DOC 完成: {fname}")
                return {
                    'full_markdown': full_text,
                    'pages': [{'page_no': 1, 'content': full_text}],
                    'total_pages': 1,
                }
        finally:
            pythoncom.CoUninitialize()
            if temp_file and temp_file.exists():
                temp_file.unlink()
    except ImportError:
        logger.debug("win32com 不可用")
    except Exception as e:
        logger.debug(f"win32com 解析失败: {e}")

    # 方法4: 使用 olefile 提取 WordDocument 流（效果有限）
    try:
        import olefile
        if olefile.isOleFile(file_path):
            ole = olefile.OleFileIO(file_path)
            if ole.exists('WordDocument'):
                text_parts = []
                for stream in ole.listdir():
                    try:
                        data = ole.openstream(stream).read()
                        for encoding in ('utf-16-le', 'utf-8', 'gbk', 'cp1252'):
                            try:
                                text = data.decode(encoding, errors='ignore')
                                clean_text = ''.join(
                                    c for c in text
                                    if c.isprintable() or c in '\n\r\t'
                                )
                                if len(clean_text) > 50:
                                    text_parts.append(clean_text)
                                    break
                            except Exception:
                                continue
                    except Exception:
                        continue
                ole.close()
                if text_parts:
                    full_text = '\n\n'.join(text_parts)
                    logger.info(f"[olefile] 解析 .doc 完成: {fname}")
                    return {
                        'full_markdown': full_text,
                        'pages': [{'page_no': 1, 'content': full_text}],
                        'total_pages': 1,
                    }
            ole.close()
    except Exception as e:
        logger.debug(f"olefile 解析失败: {e}")

    logger.warning(f"旧版 DOC 文件无法解析（建议转换为 .docx）: {fname}")
    return _empty_result()


def _parse_pptx(file_path: str) -> dict:
    """解析 PPTX/PPT 演示文稿，按幻灯片分页。"""
    ext = Path(file_path).suffix.lower()
    fname = Path(file_path).name

    # .ppt 旧格式：使用 olefile
    if ext == '.ppt':
        return _parse_ppt_ole(file_path)

    # .dps (WPS 演示文稿)：尝试作为 pptx 解析
    if ext == '.dps':
        try:
            from pptx import Presentation
            prs = Presentation(file_path)
            pages = []
            for slide_no, slide in enumerate(prs.slides, 1):
                texts = []
                for shape in slide.shapes:
                    if shape.has_text_frame:
                        for para in shape.text_frame.paragraphs:
                            if para.text.strip():
                                texts.append(para.text.strip())
                slide_text = f"## 幻灯片 {slide_no}\n\n" + '\n\n'.join(texts) if texts else ''
                pages.append({'page_no': slide_no, 'content': slide_text})
            full_markdown = '\n\n---\n\n'.join(p['content'] for p in pages)
            logger.info(f"[pptx] 解析 .dps 完成: {fname}")
            return {'full_markdown': full_markdown, 'pages': pages, 'total_pages': len(pages)}
        except Exception:
            pass
        logger.warning(f".dps 文件无法解析（可能是旧版 WPS 格式）: {fname}")
        return _empty_result()

    try:
        from pptx import Presentation
    except ImportError:
        raise RuntimeError("需要安装 python-pptx: pip install python-pptx")

    prs = Presentation(file_path)
    pages = []
    full_parts = []

    for slide_no, slide in enumerate(prs.slides, 1):
        texts = []
        # 提取文本框
        for shape in slide.shapes:
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    text = para.text.strip()
                    if text:
                        texts.append(text)
            # 提取表格
            if shape.has_table:
                rows = []
                for row in shape.table.rows:
                    cells = [cell.text.strip() for cell in row.cells]
                    rows.append(cells)
                if rows:
                    texts.append(_rows_to_markdown(rows))

        slide_text = f"## 幻灯片 {slide_no}\n\n" + '\n\n'.join(texts) if texts else ''
        pages.append({'page_no': slide_no, 'content': slide_text})
        full_parts.append(slide_text)

    full_markdown = '\n\n---\n\n'.join(full_parts)
    logger.info(f"[pptx] 解析完成: {fname}, {len(pages)} 页")
    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': len(pages),
    }


def _parse_ppt_ole(file_path: str) -> dict:
    """使用 olefile 提取 .ppt 文件的文本内容。"""
    fname = Path(file_path).name

    # 尝试用 olefile 提取文本
    try:
        import olefile
        if olefile.isOleFile(file_path):
            ole = olefile.OleFileIO(file_path)
            text_parts = []
            for stream in ole.listdir():
                try:
                    data = ole.openstream(stream).read()
                    for encoding in ('utf-16-le', 'utf-8', 'gbk'):
                        try:
                            text = data.decode(encoding, errors='ignore')
                            clean_text = ''.join(c for c in text if c.isprintable() or c in '\n\r\t')
                            if len(clean_text) > 50:
                                text_parts.append(clean_text)
                                break
                        except Exception:
                            continue
                except Exception:
                    continue
            ole.close()
            if text_parts:
                full_text = '\n\n'.join(text_parts)
                logger.info(f"[olefile] 解析 .ppt 完成: {fname}")
                return {
                    'full_markdown': full_text,
                    'pages': [{'page_no': 1, 'content': full_text}],
                    'total_pages': 1,
                }
    except Exception as e:
        logger.debug(f"olefile 解析 .ppt 失败: {e}")

    # 尝试用 PyMuPDF
    try:
        import fitz
        doc = fitz.open(file_path)
        parts = [page.get_text('text') for page in doc]
        doc.close()
        full_text = '\n\n---\n\n'.join(parts)
        if full_text.strip():
            logger.info(f"[pymupdf] 解析 .ppt 完成: {fname}")
            return {
                'full_markdown': full_text,
                'pages': [{'page_no': i+1, 'content': t} for i, t in enumerate(parts)],
                'total_pages': len(parts),
            }
    except Exception:
        pass

    logger.warning(f".ppt 文件无法解析: {fname}")
    return _empty_result()


def _parse_xlsx(file_path: str) -> dict:
    """解析 XLSX/XLS/ET 电子表格，每个 Sheet 作为一个"页"。"""
    try:
        from openpyxl import load_workbook
    except ImportError:
        raise RuntimeError("需要安装 openpyxl: pip install openpyxl")

    ext = Path(file_path).suffix.lower()
    fname = Path(file_path).name

    # .xls 旧格式
    if ext == '.xls':
        return _parse_xls_legacy(file_path)

    # .et (WPS 表格)：尝试作为 xlsx 解析
    if ext == '.et':
        try:
            wb = load_workbook(file_path, read_only=True, data_only=True)
            pages = []
            full_parts = []
            for sheet_no, ws in enumerate(wb.worksheets, 1):
                rows = []
                for row in ws.iter_rows(values_only=True):
                    cells = [str(c) if c is not None else '' for c in row]
                    if any(c.strip() for c in cells):
                        rows.append(cells)
                if not rows:
                    continue
                sheet_text = f"## {ws.title}\n\n" + _rows_to_markdown(rows)
                pages.append({'page_no': sheet_no, 'content': sheet_text})
                full_parts.append(sheet_text)
            wb.close()
            if pages:
                full_markdown = '\n\n---\n\n'.join(full_parts)
                logger.info(f"[openpyxl] 解析 .et 完成: {fname}")
                return {'full_markdown': full_markdown, 'pages': pages, 'total_pages': len(pages)}
        except Exception:
            pass
        logger.warning(f".et 文件无法解析（可能是旧版 WPS 格式）: {fname}")
        return _empty_result()

    wb = load_workbook(file_path, read_only=True, data_only=True)
    pages = []
    full_parts = []

    for sheet_no, ws in enumerate(wb.worksheets, 1):
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) if c is not None else '' for c in row]
            # 跳过全空行
            if any(c.strip() for c in cells):
                rows.append(cells)

        if not rows:
            continue

        sheet_text = f"## {ws.title}\n\n"
        sheet_text += _rows_to_markdown(rows)

        pages.append({'page_no': sheet_no, 'content': sheet_text})
        full_parts.append(sheet_text)

    wb.close()
    full_markdown = '\n\n---\n\n'.join(full_parts)
    logger.info(f"[xlsx] 解析完成: {file_path}, {len(pages)} 个 Sheet")
    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': len(pages),
    }


def _parse_xls_legacy(file_path: str) -> dict:
    """解析 .xls 旧格式。"""
    try:
        import xlrd
    except ImportError:
        # 无 xlrd 时尝试 PyMuPDF
        try:
            import fitz
            doc = fitz.open(file_path)
            parts = [page.get_text('text') for page in doc]
            doc.close()
            full_text = '\n\n'.join(parts)
            return {
                'full_markdown': full_text,
                'pages': [{'page_no': 1, 'content': full_text}],
                'total_pages': 1,
            }
        except Exception:
            logger.warning(".xls 解析需要 xlrd: pip install xlrd")
            return _empty_result()

    wb = xlrd.open_workbook(file_path)
    pages = []
    full_parts = []

    for sheet_no in range(wb.nsheets):
        ws = wb.sheet_by_index(sheet_no)
        rows = []
        for r in range(ws.nrows):
            cells = [str(ws.cell_value(r, c)) for c in range(ws.ncols)]
            if any(c.strip() for c in cells):
                rows.append(cells)
        if not rows:
            continue

        sheet_text = f"## {ws.name}\n\n" + _rows_to_markdown(rows)
        pages.append({'page_no': sheet_no + 1, 'content': sheet_text})
        full_parts.append(sheet_text)

    full_markdown = '\n\n---\n\n'.join(full_parts)
    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': len(pages),
    }


# ============================================================
# 工具函数
# ============================================================

def _rows_to_markdown(rows: list[list[str]]) -> str:
    """将二维数组转为 Markdown 表格。"""
    if not rows:
        return ''
    header = rows[0]
    md = '| ' + ' | '.join(str(c) for c in header) + ' |\n'
    md += '| ' + ' | '.join('---' for _ in header) + ' |\n'
    for row in rows[1:]:
        # 确保列数对齐
        padded = list(row) + [''] * (len(header) - len(row))
        md += '| ' + ' | '.join(str(c) for c in padded[:len(header)]) + ' |\n'
    return md


def _empty_result() -> dict:
    """返回空结果。"""
    return {
        'full_markdown': '',
        'pages': [],
        'total_pages': 0,
    }


# ============================================================
# 引擎 2: Docling 本地
# ============================================================

_docling_converter = None


def _get_docling_converter():
    """单例获取 Docling DocumentConverter"""
    global _docling_converter
    if _docling_converter is None:
        from docling.document_converter import DocumentConverter, PdfFormatOption
        from docling.datamodel.pipeline_options import PdfPipelineOptions
        from docling.datamodel.base_models import InputFormat

        cfg = PARSER_CONFIG['docling']
        pipeline_options = PdfPipelineOptions()
        pipeline_options.do_table_structure = cfg.get('table_structure', True)

        _docling_converter = DocumentConverter(
            format_options={
                InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_options),
            }
        )
        logger.info("Docling DocumentConverter 初始化完成")
    return _docling_converter


def _parse_docling_local(file_path: str) -> dict:
    """使用本地 Docling 解析。"""
    converter = _get_docling_converter()
    result = converter.convert(file_path)
    document = result.document

    full_markdown = document.export_to_markdown()

    pages = []
    page_no = 1
    while True:
        try:
            page_md = document.export_to_markdown(page_no=page_no)
            if not page_md and page_no > 1:
                break
            pages.append({
                'page_no': page_no,
                'content': page_md or '',
            })
            page_no += 1
        except Exception:
            break

    total_pages = len(pages) if pages else 1
    logger.info(f"[docling] 解析完成: {file_path}, {total_pages} 页")

    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': total_pages,
    }


# ============================================================
# 引擎 3: Docling 远程 API
# ============================================================

def _parse_docling_remote(file_path: str) -> dict:
    """
    调用远程 Docling 服务 API。

    远程服务需部署 Docling REST API（如 docling-serve），
    端点：POST /v1/convert  上传文件，返回 Markdown。
    """
    import httpx

    cfg = PARSER_CONFIG['docling_remote']
    base_url = cfg['base_url'].rstrip('/')
    timeout = cfg.get('timeout', 600)

    with open(file_path, 'rb') as f:
        response = httpx.post(
            f"{base_url}/v1/convert",
            files={'file': (Path(file_path).name, f)},
            timeout=timeout,
        )

    if response.status_code != 200:
        raise RuntimeError(
            f"Docling 远程服务返回错误 {response.status_code}: {response.text}"
        )

    data = response.json()

    # 兼容 docling-serve 的响应格式
    full_markdown = data.get('markdown', '') or data.get('content', '')
    pages_data = data.get('pages', [])

    pages = []
    if pages_data:
        for p in pages_data:
            pages.append({
                'page_no': p.get('page_no', len(pages) + 1),
                'content': p.get('content', ''),
            })
    else:
        # 远程服务未返回分页信息，整体作为一页
        pages = [{'page_no': 1, 'content': full_markdown}]

    total_pages = len(pages)
    logger.info(f"[docling-remote] 解析完成: {file_path}, {total_pages} 页")

    return {
        'full_markdown': full_markdown,
        'pages': pages,
        'total_pages': total_pages,
    }
