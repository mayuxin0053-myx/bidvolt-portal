"""本机标书递归解压引擎（纯标准库实现，不依赖后端服务）。

核心能力：
1. 中文文件名编码自动识别（UTF-8 flag / CP437→GBK / GB18030 / UTF-8），杜绝国网标书乱码；
2. 魔数识别压缩格式（兼容部分 .zip 实为 tar/gz/rar/7z 的异常包）；
3. 严格防 Zip Slip 路径穿越 + Windows 非法字符清洗 + 长路径 `\\\\?\\`（含 UNC）支持；
4. 递归展开嵌套压缩包并清理解压目录内已展开的内层压缩包（绝不修改或删除传入的原始归档包）；
5. 自动展平多余的单层壳目录，让用户打开目录直接看到正文 Word / PDF；
6. 自动生成 UTF-8 `文件清单.txt`。
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import tarfile
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from app_config import check_folder, valid_filename

logger = logging.getLogger(__name__)

_ARCHIVE_EXTS = {".zip", ".rar", ".7z", ".tar", ".gz", ".tgz"}

_ARCHIVE_MAGIC_TABLE = (
    (b"PK\x03\x04", "zip"),
    (b"PK\x05\x06", "zip"),
    (b"PK\x07\x08", "zip"),
    (b"Rar!\x1a\x07\x00", "rar"),
    (b"Rar!\x1a\x07\x01\x00", "rar"),
    (b"7z\xbc\xaf\x27\x1c", "7z"),
    (b"\x1f\x8b", "gz"),
)

_ILLEGAL_WIN_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


def _long_path(p: str) -> str:
    """Windows 长路径支持，突破 MAX_PATH 260 字符限制（含 UNC 路径）。"""
    if os.name == "nt" and os.path.isabs(p) and not p.startswith("\\\\?\\"):
        normalized = os.path.normpath(p)
        if normalized.startswith("\\\\"):
            return "\\\\?\\UNC\\" + normalized[2:]
        return "\\\\?\\" + normalized
    return p


def _strip_lp(p: str) -> str:
    if os.name == "nt" and p.startswith("\\\\?\\"):
        return "\\\\" + p[8:] if p.startswith("\\\\?\\UNC\\") else p[4:]
    return p


def format_file_size(size: int | float | None) -> str:
    if size is None or size < 0:
        return "0 B"
    val = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if val < 1024.0:
            return f"{int(val)} B" if unit == "B" else f"{val:.1f} {unit}"
        val /= 1024.0
    return f"{val:.1f} TB"


def sanitize_filename_part(name: str, max_len: int = 72) -> str:
    """清洗单个目录/文件名片段，去除 Windows 非法字符与末尾点/空格并控制长度。"""
    cleaned = _ILLEGAL_WIN_CHARS.sub("_", str(name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = "未命名项目"
    if len(cleaned) > max_len:
        digest = hashlib.md5(cleaned.encode("utf-8")).hexdigest()[:6]
        cleaned = cleaned[: max_len - 7].rstrip(" ._") + "_" + digest
    return cleaned


def build_unique_project_folder(
    base_download_dir: str | Path,
    project_code: str,
    notice_title: str,
    lot_name: str = "",
) -> Path:
    """在用户指定保存目录下生成清晰、合法且不重名的项目子文件夹路径。"""
    root = check_folder(base_download_dir)
    parts = [p.strip() for p in (project_code, notice_title, lot_name) if str(p or "").strip()]
    raw_name = "_".join(parts) if parts else f"招标文件_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    folder_name = sanitize_filename_part(raw_name, max_len=72)

    if not valid_filename(folder_name):
        raise ValueError("项目目录名称无效")
    # 独占建目录避免同名任务并发覆盖、复用已有链接或历史项目。
    for idx in range(1, 1000):
        candidate = root / (folder_name if idx == 1 else f"{folder_name}_{idx}")
        try:
            candidate.mkdir()
        except FileExistsError:
            continue
        return check_folder(candidate)
    raise FileExistsError("项目目录重名过多")


def fix_zip_filename(raw_name: str, flag_bits: int = 0) -> str:
    """修复 Windows/国网 ZIP 内中文文件名乱码（CP437 → GB18030/GBK/UTF-8）。"""
    if flag_bits & 0x800:
        return raw_name
    try:
        raw_bytes = raw_name.encode("cp437")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return raw_name

    for enc in ("utf-8", "gb18030", "gbk"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_name


def _safe_rel_components(raw_path: str) -> list[str]:
    """将压缩包内部路径归一化为安全的相对路径片段，彻底防御 Zip Slip 穿越。"""
    norm = str(raw_path or "").replace("\\", "/")
    norm = re.sub(r"^[a-zA-Z]:", "", norm).lstrip("/")
    components: list[str] = []
    for part in norm.split("/"):
        p = part.strip()
        if not p or p == ".":
            continue
        if p == "..":
            raise ValueError(f"检测到非法路径穿越（Zip Slip）: {raw_path}")
        safe_part = _ILLEGAL_WIN_CHARS.sub("_", p).strip(" .")
        if safe_part in ("", ".", ".."):
            continue
        if not valid_filename(safe_part):
            raise ValueError("压缩包内文件名无效")
        components.append(safe_part)
    return components


def _resolve_safe_dest(target_dir: Path, raw_entry_name: str) -> Path | None:
    parts = _safe_rel_components(raw_entry_name)
    if not parts:
        return None
    base_resolved = target_dir.resolve()
    dest = base_resolved.joinpath(*parts)
    try:
        dest.resolve().relative_to(base_resolved)
    except ValueError as exc:
        raise ValueError(f"目标路径越界: {raw_entry_name}") from exc
    return dest


def detect_archive_format(archive_path: str | Path) -> str | None:
    try:
        with open(_long_path(str(archive_path)), "rb") as fh:
            head = fh.read(8)
    except OSError:
        head = b""
    for magic, fmt in _ARCHIVE_MAGIC_TABLE:
        if head.startswith(magic):
            return fmt
    ext = Path(archive_path).suffix.lower().lstrip(".")
    if ext == "tar":
        return "tar"
    if ext in ("gz", "tgz"):
        return "gz"
    return None


def _is_archive_file(filename: str) -> bool:
    return Path(filename).suffix.lower() in _ARCHIVE_EXTS


def _extract_single_archive(archive_path: Path, target_dir: Path) -> None:
    fmt = detect_archive_format(archive_path)
    if fmt is None:
        raise ValueError(f"无法识别压缩格式: {archive_path.name}")

    os.makedirs(_long_path(str(target_dir)), exist_ok=True)
    base_resolved = target_dir.resolve()

    if fmt == "zip":
        with zipfile.ZipFile(_long_path(str(archive_path)), "r") as zf:
            for info in zf.infolist():
                fixed = fix_zip_filename(info.filename, info.flag_bits)
                if info.is_dir() or fixed.endswith("/") or fixed.endswith("\\"):
                    dest = _resolve_safe_dest(base_resolved, fixed)
                    if dest is not None:
                        os.makedirs(_long_path(str(dest)), exist_ok=True)
                    continue
                dest = _resolve_safe_dest(base_resolved, fixed)
                if dest is None:
                    continue
                os.makedirs(_long_path(str(dest.parent)), exist_ok=True)
                with zf.open(info, "r") as src, open(_long_path(str(dest)), "wb") as dst:
                    shutil.copyfileobj(src, dst)
        return

    if fmt in ("tar", "gz"):
        mode = "r:gz" if fmt == "gz" else "r:"
        with tarfile.open(_long_path(str(archive_path)), mode) as tf:
            for member in tf.getmembers():
                if not (member.isfile() or member.isdir()):
                    continue
                dest = _resolve_safe_dest(base_resolved, member.name)
                if dest is None:
                    continue
                if member.isdir():
                    os.makedirs(_long_path(str(dest)), exist_ok=True)
                else:
                    os.makedirs(_long_path(str(dest.parent)), exist_ok=True)
                    src = tf.extractfile(member)
                    if src is not None:
                        with src, open(_long_path(str(dest)), "wb") as dst:
                            shutil.copyfileobj(src, dst)
        return

    if fmt == "7z":
        import py7zr  # type: ignore

        with py7zr.SevenZipFile(_long_path(str(archive_path)), "r") as zf:
            for name in zf.getnames():
                _resolve_safe_dest(base_resolved, name)
            zf.extractall(path=str(base_resolved))
        return

    if fmt == "rar":
        import rarfile  # type: ignore

        with rarfile.RarFile(_long_path(str(archive_path)), "r") as rf:
            for info in rf.infolist():
                _resolve_safe_dest(base_resolved, info.filename)
            rf.extractall(path=str(base_resolved))
        return

    raise ValueError(f"不支持的压缩格式: {fmt}")


def _expand_nested_archives(root_dir: Path, max_depth: int = 8) -> None:
    """递归展开目录内的嵌套压缩包，并清理已成功展开的内层压缩包。"""
    failed: set[str] = set()
    for _ in range(max_depth):
        found: list[Path] = []
        for cur_root, _, files in os.walk(_long_path(str(root_dir))):
            clean_root = _strip_lp(cur_root)
            for fname in files:
                fpath = Path(clean_root) / fname
                key = str(fpath)
                if _is_archive_file(fname) and key not in failed:
                    found.append(fpath)
        if not found:
            break

        progressed = False
        for fpath in found:
            if not os.path.exists(_long_path(str(fpath))):
                continue
            stem = sanitize_filename_part(fpath.stem, max_len=48)
            sub_dir = fpath.parent / stem
            if os.path.exists(_long_path(str(sub_dir))):
                sub_dir = fpath.parent / f"{stem}_解压"
            try:
                _extract_single_archive(fpath, sub_dir)
                os.remove(_long_path(str(fpath)))
                progressed = True
            except OSError:
                raise
            except Exception as e:
                logger.warning("嵌套压缩包展开失败（保留原文件）type=%s", type(e).__name__)
                failed.add(str(fpath))
        if not progressed:
            break


def flatten_single_wrapper_dirs(root_dir: Path) -> None:
    """展平多余的单层壳目录（目录内仅有 1 个子目录且无任何文件时，将其内容上提一层）。"""
    for _ in range(6):
        try:
            entries = [e for e in os.listdir(_long_path(str(root_dir))) if e != "__MACOSX"]
        except OSError:
            break
        if len(entries) != 1:
            break
        only_child = root_dir / entries[0]
        if not os.path.isdir(_long_path(str(only_child))):
            break

        tmp_holder = root_dir / f"__bv_flat_{hashlib.md5(entries[0].encode('utf-8')).hexdigest()[:8]}"
        os.rename(_long_path(str(only_child)), _long_path(str(tmp_holder)))
        for item in os.listdir(_long_path(str(tmp_holder))):
            src = tmp_holder / item
            dst = root_dir / item
            shutil.move(_long_path(str(src)), _long_path(str(dst)))
        shutil.rmtree(_long_path(str(tmp_holder)), ignore_errors=True)


def list_extracted_files(root_dir: Path) -> tuple[list[dict[str, Any]], int]:
    """扫描已解压目录，返回排序后的文件清单与总字节数。"""
    items: list[dict[str, Any]] = []
    total_bytes = 0
    base = root_dir.resolve()
    for cur_root, dirs, files in os.walk(_long_path(str(base))):
        dirs[:] = [d for d in sorted(dirs, key=str.lower) if d != "__MACOSX"]
        clean_root = Path(_strip_lp(cur_root))
        for fname in sorted(files, key=str.lower):
            if fname == ".DS_Store":
                continue
            full = clean_root / fname
            try:
                size = os.path.getsize(_long_path(str(full)))
            except OSError:
                size = 0
            rel_posix = full.relative_to(base).as_posix()
            total_bytes += size
            items.append({
                "path": rel_posix,
                "rel_path": rel_posix,
                "name": fname,
                "size": size,
                "size_text": format_file_size(size),
                "ext": full.suffix.lower(),
            })
    items.sort(key=lambda x: (x["name"] == "文件清单.txt", x["path"].lower()))
    return items, total_bytes


def write_manifest_file(
    root_dir: Path,
    *,
    project_code: str = "",
    notice_title: str = "",
    lot_name: str = "",
) -> Path:
    """在解压目录根目录生成 UTF-8 编码的 `文件清单.txt`。"""
    files, total_bytes = list_extracted_files(root_dir)
    content_files = [f for f in files if f["name"] != "文件清单.txt"]

    lines = [
        "============================================================",
        "弈举投标助手 · 招标文件本地自动解压清单",
        "============================================================",
        f"项目编号：{project_code or '-'}",
        f"项目名称：{notice_title or '-'}",
    ]
    if lot_name:
        lines.append(f"分标/标包：{lot_name}")
    lines.extend([
        f"解压时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
        f"保存目录：{root_dir}",
        f"文件总数：{len(content_files)} 份（总计 {format_file_size(total_bytes)}）",
        "------------------------------------------------------------",
    ])
    for idx, f in enumerate(content_files, 1):
        lines.append(f"{idx:02d}. {f['path']}  ({f['size_text']})")
    lines.append("")

    manifest_path = root_dir / "文件清单.txt"
    with open(_long_path(str(manifest_path)), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))
    return manifest_path


def extract_archives_to_folder(
    archive_paths: list[str | Path],
    output_dir: str | Path,
    *,
    project_code: str = "",
    notice_title: str = "",
    lot_name: str = "",
) -> tuple[list[dict[str, Any]], int]:
    """将一份或多份下载产物（副本）递归解压、展平并生成 `文件清单.txt` 到 output_dir。
    严禁修改或删除传入的原始压缩包。
    """
    dest = check_folder(output_dir)

    valid_sources = [Path(p) for p in archive_paths if p and os.path.exists(_long_path(str(p)))]
    if not valid_sources:
        raise FileNotFoundError("未找到可供解压的下载文件")

    multi = len(valid_sources) > 1
    for idx, src in enumerate(valid_sources, 1):
        fmt = detect_archive_format(src)
        if fmt is not None:
            target = (dest / sanitize_filename_part(src.stem, max_len=48)) if multi else dest
            if multi and os.path.exists(_long_path(str(target))):
                target = dest / f"{sanitize_filename_part(src.stem, max_len=42)}_{idx}"
            _extract_single_archive(src, target)
        else:
            safe_name = sanitize_filename_part(src.name, max_len=80)
            shutil.copy2(_long_path(str(src)), _long_path(str(dest / safe_name)))

    _expand_nested_archives(dest)
    flatten_single_wrapper_dirs(dest)
    write_manifest_file(
        dest,
        project_code=project_code,
        notice_title=notice_title,
        lot_name=lot_name,
    )
    return list_extracted_files(dest)
