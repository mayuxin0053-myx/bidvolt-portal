"""
文件预处理服务

递归解压 zip/rar/7z/tar.gz，扫描收集所有文档文件。
"""

import os
import logging
import shutil
import zipfile
import tarfile
import hashlib
from pathlib import Path

logger = logging.getLogger(__name__)

# 安全限制
MAX_DEPTH = 5
MAX_FILES = 200
DOC_EXTENSIONS = {
    '.pdf', '.docx', '.doc', '.pptx', '.ppt',
    '.xlsx', '.xls', '.wps', '.et', '.dps',
}
ARCHIVE_EXTENSIONS = {'.zip', '.rar', '.7z', '.tar', '.gz', '.tgz'}


def _is_archive(filename: str) -> bool:
    name = filename.lower()
    return any(name.endswith(ext) for ext in ARCHIVE_EXTENSIONS)


def _is_document(filename: str) -> bool:
    return Path(filename).suffix.lower() in DOC_EXTENSIONS


def _fix_zip_filename(info) -> str:
    """
    修复 ZIP 内中文文件名编码。

    国内工具（WinRAR / 7-Zip / Windows压缩）创建的 ZIP 通常使用 GBK 编码文件名，
    但不设置 UTF-8 标记位。Python 的 zipfile 默认按 CP437 解码，产生乱码。
    修复方法：将 CP437 字符串重新编码为原始字节，再按 GBK/UTF-8 解码。

    特殊情况：有些工具创建的 ZIP 混合了 GBK 和 UTF-8 编码的文件名，
    如果文件名已经包含有效的中文字符，则不需要转换。
    """
    filename = info.filename

    # 已经标记为 UTF-8
    if info.flag_bits & 0x800:
        return filename

    # 检查文件名是否已经包含有效的中文字符（混合编码情况）
    # 如果已经有中文字符，说明 zipfile 已经正确解码，直接返回
    if any('\u4e00' <= c <= '\u9fff' for c in filename):
        return filename

    # 尝试将 CP437 编码转回原始字节
    try:
        raw = filename.encode('cp437')
    except UnicodeEncodeError:
        return filename  # 无法转回原始字节，保留原样

    # 优先 GBK（中文 Windows 最常见），再试 UTF-8
    for encoding in ('gbk', 'utf-8'):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return filename  # 全部失败，保留原样


def _extract_zip(archive_path: str, dest_dir: str):
    """解压 ZIP，自动修复中文文件名编码，并处理路径过长问题。"""
    with zipfile.ZipFile(archive_path, 'r') as zf:
        for info in zf.infolist():
            # 跳过目录条目
            if info.is_dir():
                continue

            # 修复文件名编码
            fixed_name = _fix_zip_filename(info)

            # 处理路径过长问题：简化过长的目录名
            fixed_name = _shorten_path(fixed_name)
            info.filename = fixed_name

            try:
                zf.extract(info, dest_dir)
            except OSError as e:
                if 'too long' in str(e).lower() or e.winerror == 206:
                    # 路径过长，尝试只保留文件名
                    basename = os.path.basename(fixed_name)
                    info.filename = basename
                    try:
                        zf.extract(info, dest_dir)
                        continue
                    except Exception:
                        pass
                logger.warning(f"解压文件失败 [{fixed_name}]: {e}")
            except Exception as e:
                logger.warning(f"解压文件失败 [{fixed_name}]: {e}")


def _shorten_path(filepath: str, max_segment_len: int = 60) -> str:
    """简化过长的路径段，避免 Windows 260 字符限制。"""
    parts = filepath.replace('\\', '/').split('/')
    shortened = []
    for part in parts:
        if len(part) > max_segment_len:
            # 保留前 30 + hash(8) + 后 20 + 扩展名
            name, ext = os.path.splitext(part)
            hash_part = hashlib.md5(part.encode()).hexdigest()[:8]
            if len(name) > 50:
                name = name[:30] + '_' + hash_part + '_' + name[-15:]
            part = name + ext
        shortened.append(part)
    return '/'.join(shortened)


def _extract_tar(archive_path: str, dest_dir: str):
    with tarfile.open(archive_path, 'r:*') as tf:
        tf.extractall(dest_dir, filter='data')


def _extract_7z(archive_path: str, dest_dir: str):
    try:
        import py7zr
        with py7zr.SevenZipFile(archive_path, mode='r') as zf:
            zf.extractall(path=dest_dir)
    except ImportError:
        raise RuntimeError("需要安装 py7zr: pip install py7zr")


def _extract_rar(archive_path: str, dest_dir: str):
    try:
        import rarfile
        with rarfile.RarFile(archive_path, 'r') as rf:
            rf.extractall(dest_dir)
    except ImportError:
        raise RuntimeError("需要安装 rarfile: pip install rarfile")


# 压缩文件魔数表：某些标书包会把 RAR 文件命名为 .zip，扩展名不可信。
_ARCHIVE_MAGIC_TABLE = (
    (b'PK\x03\x04', 'zip'),
    (b'PK\x05\x06', 'zip'),
    (b'PK\x07\x08', 'zip'),
    (b'Rar!\x1a\x07\x00', 'rar'),
    (b'Rar!\x1a\x07\x01\x00', 'rar'),
    (b'7z\xbc\xaf\x27\x1c', '7z'),
    (b'\x1f\x8b', 'gz'),
)


def _detect_archive_format(archive_path: str):
    """按文件魔数识别真实压缩格式。扩展名仅作 tar 兜底。"""
    try:
        with open(archive_path, 'rb') as f:
            head = f.read(8)
    except OSError:
        head = b''
    for magic, fmt in _ARCHIVE_MAGIC_TABLE:
        if head.startswith(magic):
            return fmt
    name = archive_path.lower()
    if name.endswith(('.tar.gz', '.tgz', '.gz')):
        return 'gz'
    if name.endswith('.tar'):
        return 'tar'
    return None


def _extract_archive(archive_path: str, dest_dir: str):
    """按文件魔数选择解压方式（避免 .zip 扩展名但实为 RAR 等情况）"""
    os.makedirs(dest_dir, exist_ok=True)
    fmt = _detect_archive_format(archive_path)
    if fmt is None:
        raise ValueError(f"不支持的压缩格式: {archive_path}")
    ext_shown = os.path.splitext(archive_path)[1].lower().lstrip('.') or '(无)'
    if fmt != ext_shown and not (fmt == 'gz' and ext_shown in ('gz', 'tgz')):
        logger.info("压缩格式与扩展名不符：扩展名=.%s 实际=%s (%s)",
                    ext_shown, fmt, os.path.basename(archive_path))

    if fmt == 'zip':
        _extract_zip(archive_path, dest_dir)
    elif fmt in ('tar', 'gz'):
        _extract_tar(archive_path, dest_dir)
    elif fmt == '7z':
        _extract_7z(archive_path, dest_dir)
    elif fmt == 'rar':
        _extract_rar(archive_path, dest_dir)
    else:
        raise ValueError(f"不支持的压缩格式: {fmt}")


def extract_and_scan(file_path: str, extract_dir: str) -> list[dict]:
    """
    处理上传文件，返回文档列表。

    如果是文档文件，直接返回。
    如果是压缩包，递归解压并收集所有文档。

    Returns:
        list of dict: [{'name': '文件名', 'path': '绝对路径', 'type': 'pdf/docx/...', 'size': int}]
    """
    file_path = os.path.abspath(file_path)
    extract_dir = os.path.abspath(extract_dir)

    if _is_document(file_path):
        return [{
            'name': os.path.basename(file_path),
            'path': file_path,
            'type': Path(file_path).suffix.lower().lstrip('.'),
            'size': os.path.getsize(file_path),
        }]

    if not _is_archive(file_path):
        raise ValueError(f"不支持的文件类型: {file_path}")

    # 递归解压
    os.makedirs(extract_dir, exist_ok=True)
    documents = []
    seen_paths = set()      # 已见过的文件路径（用于跳过重复文件）
    seen_names = set()      # 已见过的文件名（用于去重）
    _recursive_extract(file_path, extract_dir, documents, seen_paths, seen_names, depth=0)

    logger.info(f"扫描完成，共发现 {len(documents)} 个文档文件")
    documents.sort(key=lambda d: d['name'])
    return documents[:MAX_FILES]


def _recursive_extract(archive_path: str, dest_dir: str,
                       documents: list, seen_paths: set, seen_names: set, depth: int):
    """递归解压，收集文档文件"""
    if depth > MAX_DEPTH:
        logger.warning(f"达到最大递归深度 {MAX_DEPTH}，跳过: {archive_path}")
        return

    if len(documents) >= MAX_FILES:
        logger.warning(f"达到最大文件数 {MAX_FILES}，停止扫描")
        return

    try:
        _extract_archive(archive_path, dest_dir)
    except Exception as e:
        logger.error(f"解压失败 {archive_path}: {e}")
        return

    # 先收集文件，再处理嵌套压缩包（避免 os.walk 进入嵌套解压目录导致重复）
    nested_archives = []

    for root, dirs, files in os.walk(dest_dir):
        # 跳过 macOS 元数据 + 嵌套解压目录
        dirs[:] = [d for d in dirs
                   if not d.startswith('__MACOSX')
                   and not d.startswith('_extracted_')]

        for fname in files:
            if len(documents) >= MAX_FILES:
                return

            fpath = os.path.join(root, fname)
            fpath_lower = fpath.lower()

            # 跳过隐藏文件 / 已见过的文件路径
            if fname.startswith('.') or fname.startswith('~'):
                continue
            if fpath_lower in seen_paths:
                continue
            seen_paths.add(fpath_lower)

            if _is_document(fname):
                # 根据文件名去重（不同压缩包层级中可能有同名文件）
                fname_lower = fname.lower()
                if fname_lower in seen_names:
                    logger.debug(f"跳过重复文件名: {fname}")
                    continue
                seen_names.add(fname_lower)

                documents.append({
                    'name': fname,
                    'path': fpath,
                    'type': Path(fname).suffix.lower().lstrip('.'),
                    'size': os.path.getsize(fpath),
                })
            elif _is_archive(fname):
                nested_archives.append(fpath)

    # 最后处理嵌套压缩包
    for archive in nested_archives:
        if len(documents) >= MAX_FILES:
            break
        # 使用简短的目录名避免路径过长
        stem = Path(archive).stem
        if len(stem) > 30:
            stem = stem[:20] + '_' + hashlib.md5(stem.encode()).hexdigest()[:8]
        sub_dir = os.path.join(
            os.path.dirname(archive),
            f'_ex_{stem}',
        )
        _recursive_extract(archive, sub_dir, documents, seen_paths, seen_names, depth + 1)


def cleanup_extract_dir(extract_dir: str):
    """清理解压临时目录"""
    if os.path.exists(extract_dir):
        shutil.rmtree(extract_dir, ignore_errors=True)


def scan_extracted_dir(extract_folder: str) -> list[dict]:
    """
    扫描已解压的目录，收集文档文件。

    用于 `/api/parse/from-unzip/<id>` 主入口：解压助手已把顶层压缩包解开到
    extract_folder，parser 直接扫描该目录，无需重复解压。内部嵌套的压缩包
    会被递归展开（复用 _recursive_extract）。

    Returns:
        list of dict: 与 extract_and_scan 相同格式
    """
    extract_folder = os.path.abspath(extract_folder)
    if not os.path.isdir(extract_folder):
        raise FileNotFoundError(f"解压目录不存在: {extract_folder}")

    documents: list[dict] = []
    seen_paths: set = set()
    seen_names: set = set()
    nested_archives: list[str] = []

    for root, dirs, files in os.walk(extract_folder):
        # 跳过 macOS 元数据 + 本函数内部递归产生的 _ex_ 目录
        dirs[:] = [d for d in dirs
                   if not d.startswith('__MACOSX')
                   and not d.startswith('_extracted_')
                   and not d.startswith('_ex_')]

        for fname in files:
            if len(documents) >= MAX_FILES:
                break
            fpath = os.path.join(root, fname)
            fpath_lower = fpath.lower()
            if fname.startswith('.') or fname.startswith('~'):
                continue
            if fpath_lower in seen_paths:
                continue
            seen_paths.add(fpath_lower)

            if _is_document(fname):
                fname_lower = fname.lower()
                if fname_lower in seen_names:
                    logger.debug(f"跳过重复文件名: {fname}")
                    continue
                seen_names.add(fname_lower)
                documents.append({
                    'name': fname,
                    'path': fpath,
                    'type': Path(fname).suffix.lower().lstrip('.'),
                    'size': os.path.getsize(fpath),
                })
            elif _is_archive(fname):
                nested_archives.append(fpath)

    # 递归展开嵌套压缩包
    for archive in nested_archives:
        if len(documents) >= MAX_FILES:
            break
        stem = Path(archive).stem
        if len(stem) > 30:
            stem = stem[:20] + '_' + hashlib.md5(stem.encode()).hexdigest()[:8]
        sub_dir = os.path.join(os.path.dirname(archive), f'_ex_{stem}')
        _recursive_extract(archive, sub_dir, documents, seen_paths, seen_names, depth=0)

    logger.info(f"扫描已解压目录 {extract_folder} 完成，共发现 {len(documents)} 个文档")
    documents.sort(key=lambda d: d['name'])
    return documents[:MAX_FILES]
