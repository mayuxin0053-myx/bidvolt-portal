"""
Office/WPS 文档内嵌对象检测与提取

从 OOXML (.docx/.xlsx/.pptx) 和 OLE 二进制 (.doc/.xls/.ppt/.wps/.et) 文件中
检测并提取内嵌的文档对象（如内嵌 Excel、Word 等）。

路径约定
--------
list_embeddings 返回的 internal_path 格式：
  - ooxml:<zip_entry_name>  —— OOXML 文件中的 ZIP 条目
  - ole10:<storage_prefix>  —— OLE 文件中的 Ole10Native 流

在 zip_helpers / files 中使用 '>embed:<internal_path>' 拼接到父级索引路径末尾，
例如 '0>3>embed:ooxml:word/embeddings/oleObject1.bin'。
"""

import io
import logging
import os
import struct
import zipfile

logger = logging.getLogger(__name__)

# OOXML (ZIP-based) 可包含内嵌对象的扩展名
OOXML_EXTS = {'.docx', '.xlsx', '.pptx'}

# OLE 二进制格式扩展名
OLE_DOC_EXTS = {'.doc', '.xls', '.ppt', '.wps', '.et', '.dps'}

# 合集
OFFICE_CONTAINER_EXTS = OOXML_EXTS | OLE_DOC_EXTS

# 可直接作为独立文件的内嵌扩展名
_EMBEDDABLE_EXTS = {
    '.xlsx', '.docx', '.pptx', '.xls', '.doc', '.ppt',
    '.wps', '.et', '.dps', '.pdf',
    '.zip', '.rar', '.7z',   # 归档类内嵌（常见于 OLE Ole10Native 打包）
    '.txt', '.csv',
}


# ====================================================================
# 公开 API
# ====================================================================

def is_office_container(filename):
    """判断文件名对应的格式是否可能包含内嵌对象。"""
    return os.path.splitext(filename)[1].lower() in OFFICE_CONTAINER_EXTS


def list_embeddings(data, parent_name=''):
    """列出 Office 文件中的内嵌对象。

    Parameters
    ----------
    data : bytes
        文件内容。
    parent_name : str
        父文件名（用于生成显示名）。

    Returns
    -------
    list[dict]
        每项包含 name (显示名), internal_path (提取路径), size (字节数)。
    """
    ext = os.path.splitext(parent_name)[1].lower()
    if ext in OOXML_EXTS:
        return _list_ooxml_embeddings(data, parent_name)
    if ext in OLE_DOC_EXTS:
        return _list_ole_embeddings(data, parent_name)
    return []


def extract_embedding(data, internal_path):
    """从 Office 文件中提取指定的内嵌对象。

    Parameters
    ----------
    data : bytes
        Office 文件内容。
    internal_path : str
        list_embeddings 返回的 internal_path。

    Returns
    -------
    bytes | None
    """
    if internal_path.startswith('ooxml:'):
        return _extract_ooxml_embedding(data, internal_path[6:])
    if internal_path.startswith('ole10:'):
        return _extract_ole10_embedding(data, internal_path[6:])
    if internal_path.startswith('olepkg:'):
        return _extract_ole_package(data, internal_path[7:])
    return None


def detect_ole_type(data):
    """检测 OLE .bin 数据的实际文档类型，返回扩展名或 None。"""
    if not data:
        return None
    # 优先用 olefile 做精确检测
    try:
        import olefile
        if olefile.isOleFile(data):
            ole = olefile.OleFileIO(io.BytesIO(data))
            try:
                if ole.exists('Workbook') or ole.exists('Book'):
                    return '.xls'
                if ole.exists('WordDocument'):
                    return '.doc'
                if ole.exists('PowerPoint Document'):
                    return '.ppt'
            finally:
                ole.close()
    except ImportError:
        pass
    except Exception:
        pass
    # 回退：magic bytes
    return _detect_by_magic(data)


# ====================================================================
# OOXML 内嵌提取
# ====================================================================

def _list_ooxml_embeddings(data, parent_name):
    """列出 OOXML 文档内 `word/embeddings/` 等目录下的内嵌对象。

    OOXML 里的 `.bin` 往往是 OLE 容器，里面通过 `Package` 或
    `\\x01Ole10Native` 流包裹真实文件（xlsx/doc/zip 等）。这里调
    ``_unwrap_ole_bin`` 识别内部真实类型，再决定展示的扩展名，使
    列表能正确呈现 9 个 .zip / .xlsx 之类内嵌对象。
    """
    results = []
    base = os.path.splitext(os.path.basename(parent_name))[0]
    count = 0
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                parts = info.filename.replace('\\', '/').split('/')
                if 'embeddings' not in parts:
                    continue

                embed_ext = os.path.splitext(parts[-1])[1].lower()

                out_ext = None
                out_size = info.file_size
                if embed_ext == '.bin':
                    embed_data = zf.read(info)
                    # 优先识别 OLE 包装内真实类型（Package / Ole10Native）
                    real_ext, real_payload = _unwrap_ole_bin(embed_data)
                    if real_ext:
                        out_ext = real_ext
                        if real_payload is not None:
                            out_size = len(real_payload)
                    else:
                        # 仍保留旧行为：按 OLE 内部流识别（.xls/.doc/.ppt）或 magic
                        out_ext = detect_ole_type(embed_data)
                elif embed_ext in _EMBEDDABLE_EXTS:
                    out_ext = embed_ext

                if out_ext:
                    count += 1
                    display_name = f'{base}_内嵌{count}{out_ext}'
                    results.append({
                        'name': display_name,
                        'internal_path': f'ooxml:{info.filename}',
                        'size': out_size,
                    })
    except (zipfile.BadZipFile, Exception) as exc:
        logger.debug('列出 OOXML 内嵌对象失败: %s', exc)
    return results


def _extract_ooxml_embedding(data, zip_entry_name):
    """提取 OOXML 内嵌条目。对 .bin 自动解 OLE 包装，返回真实文件字节。"""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            raw = zf.read(zip_entry_name)
    except Exception:
        return None
    if zip_entry_name.lower().endswith('.bin'):
        _ext, payload = _unwrap_ole_bin(raw)
        if payload is not None:
            return payload
    return raw


def _unwrap_ole_bin(data):
    """对 OOXML `embeddings/*.bin` 的 OLE 包装解包。

    Returns
    -------
    (ext, payload) : tuple
        ext 形如 '.xlsx' / '.zip' / '.doc' 等；未识别时返回 (None, None)。
        payload 为解包后的文件字节。
    """
    try:
        import olefile
    except ImportError:
        return (None, None)
    if not data or not olefile.isOleFile(data):
        return (None, None)
    try:
        ole = olefile.OleFileIO(io.BytesIO(data))
    except Exception:
        return (None, None)
    try:
        # 1) 经典 OLE 文档：直接用整段 bytes 作为 .xls/.doc/.ppt
        if ole.exists('Workbook') or ole.exists('Book'):
            return ('.xls', data)
        if ole.exists('WordDocument'):
            return ('.doc', data)
        if ole.exists('PowerPoint Document'):
            return ('.ppt', data)

        # 2) Package 流：直接包着 PK 数据（常见于内嵌 xlsx/docx/pptx/zip）
        if ole.exists('Package'):
            try:
                pkg = ole.openstream('Package').read()
            except Exception:
                pkg = b''
            if pkg:
                if not pkg.startswith(b'PK\x03\x04'):
                    idx = pkg.find(b'PK\x03\x04')
                    if idx > 0:
                        pkg = pkg[idx:]
                ext = _detect_by_magic(pkg)
                if ext:
                    return (ext, pkg)
                if pkg.startswith(b'PK\x03\x04'):
                    return ('.zip', pkg)

        # 3) Ole10Native 流：含文件名 + 原始 payload
        if ole.exists('\x01Ole10Native'):
            try:
                raw = ole.openstream('\x01Ole10Native').read()
            except Exception:
                raw = b''
            result = _parse_ole10_native(raw) if raw else None
            if result:
                fname, payload = result
                if payload is not None and len(payload) > 0:
                    ext = (os.path.splitext(fname)[1].lower()
                           if fname else '')
                    if not ext or ext not in _EMBEDDABLE_EXTS:
                        magic_ext = _detect_by_magic(payload)
                        if magic_ext:
                            ext = magic_ext
                    if not ext:
                        ext = '.bin'
                    return (ext, payload)
    finally:
        ole.close()
    return (None, None)


# ====================================================================
# OLE 二进制格式内嵌提取
# ====================================================================

def _list_ole_embeddings(data, parent_name):
    try:
        import olefile
    except ImportError:
        return []

    results = []
    base = os.path.splitext(os.path.basename(parent_name))[0]
    count = 0
    try:
        if not olefile.isOleFile(data):
            return []
        ole = olefile.OleFileIO(io.BytesIO(data))
        try:
            entries = ole.listdir(storages=False, streams=True)
            # 收集 ObjectPool 下的所有子存储 ID
            obj_ids = sorted({
                e[1] for e in entries
                if len(e) >= 3 and e[0] == 'ObjectPool'
            })
            for obj_id in obj_ids:
                # 方式1: \x01Ole10Native 流（经典嵌入格式）
                native_stream = f'ObjectPool/{obj_id}/\x01Ole10Native'
                if ole.exists(native_stream):
                    try:
                        raw = ole.openstream(native_stream).read()
                        result = _parse_ole10_native(raw)
                        if result:
                            fname, fdata = result
                            ext = os.path.splitext(fname)[1].lower() if '.' in fname else ''
                            if ext:
                                count += 1
                                display_name = f'{base}_内嵌{count}{ext}'
                                results.append({
                                    'name': display_name,
                                    'internal_path': f'ole10:ObjectPool/{obj_id}',
                                    'size': len(fdata),
                                })
                    except Exception:
                        pass
                    continue

                # 方式2: package 流（WPS/Office 常用的 OLE Package 格式）
                pkg_stream = f'ObjectPool/{obj_id}/package'
                if ole.exists(pkg_stream):
                    try:
                        pkg_data = ole.openstream(pkg_stream).read()
                        if not pkg_data:
                            continue
                        # 检测 package 数据的实际文件类型
                        ext = detect_ole_type(pkg_data)
                        if not ext:
                            ext = _detect_by_magic(pkg_data)
                        if ext:
                            count += 1
                            display_name = f'{base}_内嵌{count}{ext}'
                            results.append({
                                'name': display_name,
                                'internal_path': f'olepkg:ObjectPool/{obj_id}/package',
                                'size': len(pkg_data),
                            })
                    except Exception:
                        pass
                    continue

                # 方式3: CONTENTS 流（部分场景）
                contents_stream = f'ObjectPool/{obj_id}/CONTENTS'
                if ole.exists(contents_stream):
                    try:
                        c_data = ole.openstream(contents_stream).read()
                        if not c_data:
                            continue
                        ext = detect_ole_type(c_data)
                        if not ext:
                            ext = _detect_by_magic(c_data)
                        if ext:
                            count += 1
                            display_name = f'{base}_内嵌{count}{ext}'
                            results.append({
                                'name': display_name,
                                'internal_path': f'olepkg:ObjectPool/{obj_id}/CONTENTS',
                                'size': len(c_data),
                            })
                    except Exception:
                        pass
        finally:
            ole.close()
    except Exception as exc:
        logger.debug('列出 OLE 内嵌对象失败: %s', exc)
    return results


def _extract_ole10_embedding(data, storage_prefix):
    try:
        import olefile
    except ImportError:
        return None
    try:
        ole = olefile.OleFileIO(io.BytesIO(data))
        try:
            stream_path = f'{storage_prefix}/\x01Ole10Native'
            if not ole.exists(stream_path):
                return None
            raw = ole.openstream(stream_path).read()
            result = _parse_ole10_native(raw)
            return result[1] if result else None
        finally:
            ole.close()
    except Exception:
        return None


def _extract_ole_package(data, stream_path):
    """从 OLE 文件中提取 package/CONTENTS 流的原始数据。"""
    try:
        import olefile
    except ImportError:
        return None
    try:
        ole = olefile.OleFileIO(io.BytesIO(data))
        try:
            if not ole.exists(stream_path):
                return None
            return ole.openstream(stream_path).read()
        finally:
            ole.close()
    except Exception:
        return None


# ====================================================================
# 辅助函数
# ====================================================================

def _detect_by_magic(data):
    """通过 magic bytes 做基本格式判断。"""
    if not data or len(data) < 4:
        return None
    if data[:2] == b'PK':
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                names = zf.namelist()
                if any('word/' in n for n in names):
                    return '.docx'
                if any('xl/' in n for n in names):
                    return '.xlsx'
                if any('ppt/' in n for n in names):
                    return '.pptx'
        except Exception:
            pass
    return None


def _parse_ole10_native(data):
    """解析 Ole10Native 流。

    标准布局（MS-OLEDS Ole10Native）::

        [4B TotalSize]
        [2B flags]
        [label\\0]          (ANSI, 不含路径的文件名)
        [filename\\0]       (ANSI, 原始完整路径)
        [4B unknown1]       (有的实现里是 flags, 有的是 length)
        [4B unknown2]
        [tempPath\\0]       (ANSI)
        [4B NativeDataSize]
        [NativeData ...]

    历史实现里把 unknown1/unknown2 合计 8B 当成 2B，导致偏移错位、
    把 tempPath 的前部当成 payload（只能解出几十字节）。现用 8B，
    并在 NativeDataSize 不合理时回退搜索 magic。

    Returns (filename, file_data) or None.
    """
    try:
        if len(data) < 6:
            return None
        pos = 4   # skip total_size
        pos += 2  # skip flags
        # label (null-terminated ANSI)
        end = data.index(b'\x00', pos)
        pos = end + 1
        # filename (null-terminated ANSI)；中文环境多为 GBK
        end = data.index(b'\x00', pos)
        raw_name = data[pos:end]
        try:
            filename = raw_name.decode('gbk', errors='replace')
        except Exception:
            filename = raw_name.decode('ascii', errors='replace')
        pos = end + 1
        # 两个 DWORD：unknown1 + unknown2（共 8 字节）
        pos += 8
        # temp path (null-terminated ANSI)
        end = data.index(b'\x00', pos)
        pos = end + 1
        # native data size (4B LE)
        if pos + 4 > len(data):
            return _ole10_search_fallback(data, filename)
        native_size = struct.unpack_from('<I', data, pos)[0]
        pos += 4
        if native_size <= 0 or pos + native_size > len(data):
            return _ole10_search_fallback(data, filename)
        return (filename, data[pos:pos + native_size])
    except (ValueError, struct.error):
        return _ole10_search_fallback(data, '')


def _ole10_search_fallback(data, filename):
    """Ole10Native 解析失败时的兜底：在数据中搜索常见 magic 回推 payload。

    成功找到且前置 4B DWORD 与剩余长度吻合时，返回 (filename, payload)。
    """
    candidates = (
        (b'PK\x03\x04', 'zip/xlsx/docx/pptx'),
        (b'\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1', 'ole'),
        (b'%PDF', 'pdf'),
        (b'Rar!\x1a\x07', 'rar'),
        (b'7z\xbc\xaf\x27\x1c', '7z'),
    )
    for sig, _label in candidates:
        idx = data.find(sig)
        if idx < 4:
            continue
        size = struct.unpack_from('<I', data, idx - 4)[0]
        # 大小应在合理范围（>=sig 长度，<=剩余 data 长度）
        remain = len(data) - idx
        if size < len(sig) or size > remain:
            # 没有 DWORD-size 也能用：直接取到末尾
            return (filename, data[idx:])
        return (filename, data[idx:idx + size])
    return None
