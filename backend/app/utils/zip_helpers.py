"""
ZIP 文件工具函数

处理嵌套 ZIP 读取、中文文件名编码修复等。
"""

import io
import logging
import os
import zipfile

from app.utils.embed_extract import (
    extract_embedding,
    is_office_container,
    list_embeddings,
)

logger = logging.getLogger(__name__)


def fix_zip_filename(name):
    """修复 ZIP 内中文文件名编码（cp437 -> gbk）"""
    try:
        return name.encode('cp437').decode('gbk')
    except (UnicodeDecodeError, UnicodeEncodeError):
        return name


def read_zip_entry(zf, info):
    """读取 ZIP 条目内容，兼容中文文件名编码不一致的情况。"""
    try:
        return zf.read(info)
    except zipfile.BadZipFile:
        import struct
        fp = zf.fp
        fp.seek(info.header_offset)
        fheader = fp.read(30)
        if len(fheader) < 30:
            return None
        fname_len = struct.unpack('<H', fheader[26:28])[0]
        extra_len = struct.unpack('<H', fheader[28:30])[0]
        fp.read(fname_len + extra_len)
        if info.compress_type == zipfile.ZIP_STORED:
            return fp.read(info.compress_size)
        elif info.compress_type == zipfile.ZIP_DEFLATED:
            import zlib
            raw = fp.read(info.compress_size)
            return zlib.decompress(raw, -15)
        return None


def list_zip_entries(data, prefix=''):
    """递归列出 ZIP 内所有最终文件（ZIP 视为目录展开）。

    返回 list[dict]，每项包含:
      - name: 显示名
      - path: 用 '>' 分隔的层级路径（使用索引），用于从嵌套 ZIP 中提取
      - size: 文件大小
    """
    results = []
    try:
        src = io.BytesIO(data) if isinstance(data, bytes) else data
        with zipfile.ZipFile(src) as zf:
            infolist = zf.infolist()
            for idx, info in enumerate(infolist):
                if info.is_dir():
                    continue
                name = fix_zip_filename(info.filename)
                basename = name.rsplit('/', 1)[-1] if '/' in name else name
                entry_path = f'{prefix}>{idx}' if prefix else str(idx)
                if basename.lower().endswith('.zip'):
                    try:
                        inner_data = read_zip_entry(zf, info)
                        if inner_data:
                            results.extend(list_zip_entries(inner_data, prefix=entry_path))
                        else:
                            results.append({'name': basename, 'path': entry_path,
                                            'size': info.file_size})
                    except Exception:
                        results.append({'name': basename, 'path': entry_path,
                                        'size': info.file_size})
                else:
                    results.append({'name': basename, 'path': entry_path,
                                    'size': info.file_size})
                    # 检测 Office/WPS 文档中的内嵌对象
                    if is_office_container(basename):
                        try:
                            file_data = read_zip_entry(zf, info)
                            if file_data:
                                for emb in list_embeddings(file_data, basename):
                                    results.append({
                                        'name': emb['name'],
                                        'path': f'{entry_path}>embed:{emb["internal_path"]}',
                                        'size': emb['size'],
                                    })
                        except Exception:
                            pass
    except Exception:
        pass
    return results


def extract_from_nested_zip(zip_path, index_path):
    """根据 '>' 分隔的索引路径从可能嵌套的 ZIP 中提取文件内容。

    支持 '>embed:<internal_path>' 后缀，用于提取 Office 文档中的内嵌对象。
    """
    # 分离内嵌路径
    embed_internal = None
    embed_marker = '>embed:'
    marker_pos = index_path.find(embed_marker)
    if marker_pos != -1:
        embed_internal = index_path[marker_pos + len(embed_marker):]
        index_path = index_path[:marker_pos]

    indices = [int(x) for x in index_path.split('>')]
    with open(zip_path, 'rb') as f:
        data = f.read()

    for idx in indices:
        zf = zipfile.ZipFile(io.BytesIO(data))
        infolist = zf.infolist()
        if idx < 0 or idx >= len(infolist):
            zf.close()
            return None
        data = read_zip_entry(zf, infolist[idx])
        zf.close()
        if data is None:
            return None

    # 若有内嵌路径，从 Office 文件中提取内嵌对象
    if embed_internal:
        return extract_embedding(data, embed_internal)

    return data


def unique_filename(existing, name):
    """如果 name 在 existing 集合中已存在，追加 (1)/(2)/… 直到唯一。"""
    if name not in existing:
        existing.add(name)
        return name
    base, ext = os.path.splitext(name)
    idx = 1
    while True:
        candidate = f'{base}({idx}){ext}'
        if candidate not in existing:
            existing.add(candidate)
            return candidate
        idx += 1


def first_underscore_seg(name: str) -> str:
    """以 '_' 分隔取第 1 段；若不含 '_' 返回原值。"""
    if not name:
        return ''
    seg = name.split('_', 1)[0]
    return seg or name


def compute_extract_zip_name(original_filename: str, extract_folder: str) -> str:
    """统计解压目录的一级子目录，生成下载 ZIP 文件名。

    规则：
    - 如果只有一个一级目录: `{原始文件名前缀}_{一级目录名前缀}_extract.zip`
    - 其它（零/多个一级目录）: `{原始文件名前缀}_extract.zip`
    - 前缀 = 以 '_' 分隔取第 1 段（文件名去除扩展名后）
    """
    base = os.path.splitext(original_filename or '')[0]
    proj = first_underscore_seg(base) or 'extract'

    d1_names = []
    try:
        if extract_folder and os.path.isdir(extract_folder):
            d1_names = [n for n in os.listdir(extract_folder)
                        if os.path.isdir(os.path.join(extract_folder, n))]
    except OSError:
        d1_names = []

    if len(d1_names) == 1:
        d1 = first_underscore_seg(d1_names[0])
        return f'{proj}_{d1}_extract.zip'
    return f'{proj}_extract.zip'


def collect_zip_flat(zip_src, collected, names_seen):
    """递归展开 ZIP（含嵌套 ZIP），将所有最终文件扁平收集。

    zip_src: 磁盘路径(str) 或内存数据(bytes)
    collected: list of (display_name, bytes)
    names_seen: set，用于冲突重命名
    """
    try:
        src = zip_src if isinstance(zip_src, str) else io.BytesIO(zip_src)
        with zipfile.ZipFile(src) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                raw_name = fix_zip_filename(info.filename)
                basename = raw_name.rsplit('/', 1)[-1] if '/' in raw_name else raw_name
                data = read_zip_entry(zf, info)
                if data is None:
                    continue
                if basename.lower().endswith('.zip'):
                    collect_zip_flat(data, collected, names_seen)
                else:
                    unique = unique_filename(names_seen, basename)
                    collected.append((unique, data))
                    # 同时收集 Office/WPS 文档中的内嵌对象
                    if is_office_container(basename):
                        try:
                            for emb in list_embeddings(data, basename):
                                emb_data = extract_embedding(data, emb['internal_path'])
                                if emb_data:
                                    emb_unique = unique_filename(names_seen, emb['name'])
                                    collected.append((emb_unique, emb_data))
                        except Exception:
                            pass
    except Exception as e:
        logger.warning(f'展开 ZIP 失败: {e}')
