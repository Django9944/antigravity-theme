#!/usr/bin/env python3
"""Python 3 fallback ASAR patcher sharing core/hook-body.js and manifest.json with core/asar-patcher.js."""

import hashlib
import json
import os
import platform
import re
import stat
import struct
import subprocess
import sys
from datetime import datetime, timezone

try:
    import pwd
except ImportError:
    pwd = None

CORE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_MANIFEST_PATH = os.path.join(os.path.dirname(CORE_DIR), "manifest.json")
DEFAULT_HOOK_BODY_PATH = os.path.join(CORE_DIR, "hook-body.js")
SUPPORTED_PROTOCOL = 4
FUSE_SENTINEL = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"

_CONFIG_CACHE = {}


def detect_hook_protocol(text, cfg=None):
    if not text:
        return None
    max_proto = None
    for m in re.finditer(r"Antigravity Custom Theme Hook v(\d+)(?:\s*\(proto=(\d+)\))?", str(text)):
        raw_proto = m.group(2) or m.group(1)
        try:
            proto = int(raw_proto)
        except ValueError:
            continue
        if max_proto is None or proto > max_proto:
            max_proto = proto
    if max_proto is not None:
        return max_proto
    if isinstance(cfg, dict) and cfg.get("legacy_marker") and cfg["legacy_marker"] in str(text):
        return 1
    return None


def load_manifest(manifest_path=DEFAULT_MANIFEST_PATH):
    if not os.path.isfile(manifest_path):
        raise RuntimeError(f"找不到清单文件: {manifest_path}")
    with open(manifest_path, "r", encoding="utf-8") as mf:
        manifest = json.load(mf)
    if not isinstance(manifest, dict):
        raise RuntimeError(f"清单文件格式无效: {manifest_path}")
    for key in ("hookVersion", "hookStartMarker", "hookEndMarker", "legacyMarker"):
        val = manifest.get(key)
        if not isinstance(val, str) or not val.strip():
            raise RuntimeError(f"清单文件缺少必要字段: {key}")
    if not isinstance(manifest.get("anchors"), list):
        raise RuntimeError("清单文件缺少必要字段: anchors")
    return manifest


def load_hook_body(hook_body_path=DEFAULT_HOOK_BODY_PATH):
    if not os.path.isfile(hook_body_path):
        raise RuntimeError(f"找不到 Hook 模板文件: {hook_body_path}")
    with open(hook_body_path, "r", encoding="utf-8") as hf:
        return hf.read().replace("\r\n", "\n").rstrip()


def build_hook_block(manifest, hook_body, anchor_source="exact"):
    safe_source = "fallback-regex" if anchor_source == "fallback-regex" else "exact"
    normalized = str(hook_body).replace("\r\n", "\n").rstrip().replace("__AGT_ANCHOR_SOURCE__", safe_source)
    return f"\n{manifest['hookStartMarker']}\n{normalized}\n{manifest['hookEndMarker']}"


def build_hook_patterns(manifest):
    start_raw = str(manifest.get("hookStartMarker", ""))
    ver_raw = str(manifest.get("hookVersion", ""))
    end_esc = re.escape(manifest["hookEndMarker"])
    legacy_esc = re.escape(manifest["legacyMarker"])
    placeholder = "__AGT_HOOK_VER_PLACEHOLDER__"
    if ver_raw:
        ver_proto_re = re.compile(rf"{re.escape(ver_raw)}(?:\s*\(proto=\d+\))?")
        if ver_proto_re.search(start_raw):
            template = ver_proto_re.sub(placeholder, start_raw, count=1)
            start_any_ver = re.escape(template).replace(placeholder, r"v\d+(?:\s*\(proto=\d+\))?")
        else:
            start_any_ver = re.escape(start_raw)
    else:
        start_any_ver = re.escape(start_raw)
    return {
        "outdated_hook_re": re.compile(start_any_ver),
        "block_leading_re": re.compile(rf"\r?\n{start_any_ver}[\s\S]*?{end_esc}"),
        "block_trailing_re": re.compile(rf"{start_any_ver}[\s\S]*?{end_esc}\r?\n?"),
        "legacy_block_re": re.compile(
            rf"[ \t]*// === Antigravity {legacy_esc}(?: v\d+)? \(start\) ===[\s\S]*?// === Antigravity {legacy_esc}(?: v\d+)? \(end\) ===\r?\n?"
        ),
    }


def get_engine_config(manifest_path=DEFAULT_MANIFEST_PATH, hook_body_path=DEFAULT_HOOK_BODY_PATH):
    key = (os.path.abspath(manifest_path), os.path.abspath(hook_body_path))
    if key in _CONFIG_CACHE:
        return _CONFIG_CACHE[key]
    manifest = load_manifest(key[0])
    hook_body = load_hook_body(key[1])
    patterns = build_hook_patterns(manifest)
    fallback_re_src = manifest.get("anchorFallbackRegex")
    cfg = {
        "manifest": manifest,
        "hook_body": hook_body,
        "hook_block": build_hook_block(manifest, hook_body),
        "anchors": manifest["anchors"],
        "fallback_re": re.compile(fallback_re_src) if fallback_re_src else None,
        "hook_version": manifest["hookVersion"],
        "hook_start": manifest["hookStartMarker"],
        "hook_end": manifest["hookEndMarker"],
        "legacy_marker": manifest["legacyMarker"],
        "current_patch_status": f"PATCHED_{str(manifest['hookVersion']).upper()}",
        **patterns,
    }
    _CONFIG_CACHE[key] = cfg
    return cfg


def find_anchor_with_source(text, cfg):
    if not text:
        return None, None
    for a in cfg["anchors"]:
        if a in text:
            return a, "exact"
    if cfg["fallback_re"] is not None:
        m = cfg["fallback_re"].search(text)
        if m:
            return m.group(0), "fallback-regex"
    return None, None


def find_anchor(text, cfg):
    anchor, _source = find_anchor_with_source(text, cfg)
    return anchor


def collect_utils(root):
    found = []

    def walk(node, rel):
        files = node.get("files") if isinstance(node, dict) else None
        if not isinstance(files, dict):
            return
        for name, child in files.items():
            if not isinstance(child, dict):
                continue
            nxt = f"{rel}/{name}" if rel else name
            if "files" in child:
                walk(child, nxt)
            elif name == "utils.js" and "offset" in child and "size" in child:
                found.append((nxt, child))

    walk(root, "")
    found.sort(key=lambda item: (0 if item[0] == "dist/utils.js" else 1, item[0]))
    return found


def parse_asar(path, cfg):
    if not os.path.isfile(path):
        raise RuntimeError(f"ASAR 文件不存在: {path}")
    file_size = os.path.getsize(path)
    if file_size < 16:
        raise RuntimeError(f"ASAR 文件长度不足 16 字节: {path}")
    with open(path, "rb") as f:
        prefix = f.read(16)
        if len(prefix) < 16:
            raise RuntimeError(f"ASAR 文件长度不足 16 字节: {path}")
        u0, H, _payload_size, json_len = struct.unpack("<IIII", prefix)
        data_start = 8 + H
        if u0 != 4 or json_len == 0 or 16 + json_len > file_size or data_start > file_size:
            raise RuntimeError(f"ASAR 头部结构无效 (u0={u0}, H={H}, jsonLen={json_len}, len={file_size})")
        json_bytes = f.read(json_len)
        if len(json_bytes) != json_len:
            raise RuntimeError(f"ASAR 头部 JSON 读取不完整 (expected={json_len}, actual={len(json_bytes)})")
        tree = json.loads(json_bytes.decode("utf-8", errors="replace"))
        candidates = collect_utils(tree)
        if not candidates:
            raise RuntimeError("ASAR 头部未找到 utils.js 条目")
        selected = None
        for rel, node in candidates:
            try:
                off = int(node["offset"])
                sz = int(node["size"])
            except (TypeError, ValueError):
                continue
            if off < 0 or sz <= 0 or data_start + off + sz > file_size:
                continue
            f.seek(data_start + off)
            raw_entry = f.read(sz)
            if len(raw_entry) != sz:
                continue
            content = raw_entry.decode("utf-8", errors="replace")
            if find_anchor(content, cfg) or cfg["hook_start"] in content or cfg["legacy_marker"] in content:
                selected = (rel, node, off, sz, content)
                break
            if selected is None:
                selected = (rel, node, off, sz, content)
    if selected is None:
        raise RuntimeError("ASAR 中的 utils.js 偏移或大小越界")
    return json_bytes, file_size, data_start, json_len, tree, selected[0], selected[1], selected[2], selected[3], selected[4]


def read_fuse_wire_from_binary(bin_path):
    chunk_size = 4 * 1024 * 1024
    overlap = 128
    try:
        with open(bin_path, "rb") as f:
            f.seek(0, os.SEEK_END)
            total = f.tell()
            pos = 0
            while pos < total:
                f.seek(pos)
                chunk = f.read(chunk_size)
                if not chunk:
                    break
                hit = chunk.find(FUSE_SENTINEL)
                if hit != -1:
                    f.seek(pos + hit)
                    tail = f.read(128)
                    if len(tail) >= 34 and tail[:32] == FUSE_SENTINEL:
                        fuse_ver = tail[32]
                        fuse_cnt = tail[33]

                        def read_flag(idx):
                            if idx >= fuse_cnt or 34 + idx >= len(tail):
                                return None
                            b = tail[34 + idx]
                            if b == 0x31:
                                return True
                            if b == 0x30:
                                return False
                            return None

                        return {
                            "fuseVersion": fuse_ver,
                            "fuseCount": fuse_cnt,
                            "runAsNodeEnabled": read_flag(0),
                            "asarIntegrityValidationEnabled": read_flag(4),
                            "onlyLoadAppFromAsarEnabled": read_flag(5),
                        }
                if pos + len(chunk) >= total:
                    break
                pos += max(1, len(chunk) - overlap)
    except Exception:
        pass
    return None


def inspect_host_fuses(target_path, json_bytes, jlen):
    abs_asar = os.path.abspath(target_path)
    res_dir = os.path.dirname(abs_asar)
    parent_dir = os.path.dirname(res_dir)
    is_mac_bundle = os.path.basename(res_dir) == "Resources" and os.path.basename(parent_dir) == "Contents"
    cands = (
        [
            os.path.join(parent_dir, "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework"),
            os.path.join(parent_dir, "Frameworks", "Electron Framework.framework", "Electron Framework"),
        ]
        if is_mac_bundle
        else [
            os.path.join(parent_dir, "Antigravity.exe"),
            os.path.join(parent_dir, "antigravity"),
            os.path.join(parent_dir, "Electron"),
        ]
    )
    bin_path = None
    wire = None
    for c in cands:
        if os.path.isfile(c):
            bin_path = c
            wire = read_fuse_wire_from_binary(c)
            if wire:
                break
    actual_hdr_sha = hashlib.sha256(json_bytes[:jlen]).hexdigest()
    plist_expected = None
    plist_match = None
    if is_mac_bundle:
        plist_path = os.path.join(parent_dir, "Info.plist")
        if os.path.isfile(plist_path):
            try:
                with open(plist_path, "r", encoding="utf-8", errors="ignore") as pf:
                    ptxt = pf.read()
                idx = ptxt.find("<key>ElectronAsarIntegrity</key>")
                if idx != -1:
                    asar_base = re.escape(os.path.basename(abs_asar))
                    m = re.search(
                        rf"<key>Resources/{asar_base}</key>\s*<dict>(?:(?!</dict>)[\s\S])*?<key>hash</key>\s*<string>([a-fA-F0-9]{{64}})</string>",
                        ptxt[idx:],
                        re.I,
                    )
                    if m:
                        plist_expected = m.group(1).lower()
                        plist_match = plist_expected == actual_hdr_sha
            except Exception:
                pass
    return {
        "binaryFound": bool(bin_path),
        "binaryPath": bin_path,
        "fuseVersion": wire["fuseVersion"] if wire else None,
        "fuseCount": wire["fuseCount"] if wire else None,
        "runAsNodeEnabled": wire["runAsNodeEnabled"] if wire else None,
        "asarIntegrityValidationEnabled": wire["asarIntegrityValidationEnabled"] if wire else None,
        "onlyLoadAppFromAsarEnabled": wire["onlyLoadAppFromAsarEnabled"] if wire else None,
        "actualHeaderSha256": actual_hdr_sha,
        "plistExpectedHeaderSha256": plist_expected,
        "plistHeaderMatch": plist_match,
    }


def strip_hooks(text, cfg):
    out = cfg["block_leading_re"].sub("", text)
    out = cfg["block_trailing_re"].sub("", out)
    out = cfg["legacy_block_re"].sub("", out)
    return out


STREAM_CHUNK_BYTES = 4 * 1024 * 1024


def verify_integrity(asar_path, file_size, data_start, node):
    try:
        off, sz = int(node["offset"]), int(node["size"])
    except (TypeError, ValueError, KeyError):
        return False
    if off < 0 or sz < 0 or data_start + off + sz > file_size:
        return False
    integ = node.get("integrity")
    if not integ:
        return True
    bs = int(integ.get("blockSize", STREAM_CHUNK_BYTES)) or STREAM_CHUNK_BYTES
    blocks = integ.get("blocks", [])
    expected = 0 if sz == 0 else (sz + bs - 1) // bs
    if len(blocks) != expected:
        return False
    total_hash = hashlib.sha256()
    with open(asar_path, "rb") as f:
        f.seek(data_start + off)
        remaining = sz
        for i in range(expected):
            to_read = min(bs, remaining)
            block_hash = hashlib.sha256()
            block_rem = to_read
            while block_rem > 0:
                chunk = f.read(min(STREAM_CHUNK_BYTES, block_rem))
                if not chunk:
                    return False
                total_hash.update(chunk)
                block_hash.update(chunk)
                block_rem -= len(chunk)
            if block_hash.hexdigest() != str(blocks[i]).lower():
                return False
            remaining -= to_read
    return total_hash.hexdigest() == str(integ.get("hash", "")).lower()


def verify_all_bounds(file_size, data_start, root):
    def walk(node):
        if not isinstance(node, dict):
            return True
        files = node.get("files")
        if not isinstance(files, dict):
            return True
        for v in files.values():
            if not isinstance(v, dict):
                continue
            if "files" in v:
                if not walk(v):
                    return False
            elif "offset" in v and "size" in v:
                try:
                    v_off, v_sz = int(v["offset"]), int(v["size"])
                except (TypeError, ValueError):
                    return False
                if v_off < 0 or v_sz < 0 or data_start + v_off + v_sz > file_size:
                    return False
        return True

    return walk(root)


def stream_copy_bytes(src_f, dst_f, start_offset, byte_length):
    if byte_length <= 0:
        return
    src_f.seek(start_offset)
    remaining = byte_length
    while remaining > 0:
        chunk = src_f.read(min(STREAM_CHUNK_BYTES, remaining))
        if not chunk:
            raise RuntimeError(f"流式复制 ASAR 数据提前遇到 EOF (剩余 {remaining} 字节)")
        dst_f.write(chunk)
        remaining -= len(chunk)


def rebuild_asar_atomic(target_asar, output_asar, file_size, data_start, tree, u_node, old_off, old_sz, new_str, verify_fn):
    new_bytes = new_str.encode("utf-8")
    delta = len(new_bytes) - old_sz
    u_node["size"] = len(new_bytes)
    bs = int(u_node.get("integrity", {}).get("blockSize", STREAM_CHUNK_BYTES)) or STREAM_CHUNK_BYTES
    blocks = [hashlib.sha256(new_bytes[i : i + bs]).hexdigest() for i in range(0, len(new_bytes), bs)]
    u_node["integrity"] = {
        "algorithm": "SHA256",
        "hash": hashlib.sha256(new_bytes).hexdigest(),
        "blockSize": bs,
        "blocks": blocks,
    }

    def shift(node):
        if not isinstance(node, dict) or "files" not in node:
            return
        for v in node["files"].values():
            if not isinstance(v, dict):
                continue
            if "files" in v:
                shift(v)
            elif "offset" in v and int(v["offset"]) > old_off:
                v["offset"] = str(int(v["offset"]) + delta)

    shift(tree)
    new_json = json.dumps(tree, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_payload = 4 + len(new_json) + pad
    new_H = 8 + len(new_json) + pad
    hdr = struct.pack("<IIII", 4, new_H, new_payload, len(new_json)) + new_json + (b"\x00" * pad)

    abs_out = os.path.abspath(output_asar)
    out_dir = os.path.dirname(abs_out) or "."
    os.makedirs(out_dir, exist_ok=True)
    tmp_out = os.path.join(out_dir, f".{os.path.basename(abs_out)}.pytmp.{os.getpid()}")
    tail_start = data_start + old_off + old_sz
    tail_len = file_size - tail_start
    new_total_size = len(hdr) + old_off + len(new_bytes) + tail_len

    try:
        with open(target_asar, "rb") as src_f, open(tmp_out, "wb") as dst_f:
            dst_f.write(hdr)
            stream_copy_bytes(src_f, dst_f, data_start, old_off)
            dst_f.write(new_bytes)
            stream_copy_bytes(src_f, dst_f, tail_start, tail_len)
            dst_f.flush()
            os.fsync(dst_f.fileno())
        verify_fn(tmp_out)
        os.replace(tmp_out, abs_out)
    except Exception:
        try:
            if os.path.exists(tmp_out):
                os.unlink(tmp_out)
        except Exception:
            pass
        raise
    return new_total_size - file_size


def format_snapshot_age(measured_at):
    try:
        raw = str(measured_at or "").strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        age_ms = max(0.0, (datetime.now(timezone.utc) - dt).total_seconds() * 1000.0)
        stale = age_ms > 24 * 3600 * 1000
        secs = int(age_ms // 1000)
        if secs < 60:
            return f"{secs}s", stale
        mins = secs // 60
        if mins < 60:
            return f"{mins}m", stale
        hours = mins // 60
        if hours < 48:
            return f"{hours}h", stale
        return f"{hours // 24}d", stale
    except Exception:
        return "unknown", False


def get_current_username():
    if pwd is not None and hasattr(os, "getuid"):
        try:
            return pwd.getpwuid(os.getuid()).pw_name
        except Exception:
            pass
    return os.environ.get("USER") or os.environ.get("USERNAME") or "unknown"


def resolve_posix_owner(uid):
    if not isinstance(uid, int):
        return "unknown"
    if pwd is not None:
        try:
            return pwd.getpwuid(uid).pw_name
        except Exception:
            pass
    return str(uid)


def parse_doctor_options(extra_args):
    use_json = False
    user_data_dir = None
    i = 0
    while i < len(extra_args):
        arg = extra_args[i]
        if arg == "--json":
            use_json = True
        elif arg == "--user-data-dir":
            if i + 1 >= len(extra_args) or not extra_args[i + 1]:
                raise RuntimeError("参数 --user-data-dir 缺少目录路径")
            i += 1
            user_data_dir = extra_args[i]
        elif isinstance(arg, str) and arg.startswith("--user-data-dir="):
            user_data_dir = arg[len("--user-data-dir="):]
            if not user_data_dir:
                raise RuntimeError("参数 --user-data-dir 缺少目录路径")
        i += 1
    return use_json, user_data_dir


def sha256_file_hex(file_path):
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def inspect_doctor_user_data(user_data_dir):
    resolved_user_data = os.path.abspath(user_data_dir)
    health_path = os.path.join(resolved_user_data, "custom-theme-health.json")
    runtime_health = {
        "present": False,
        "registryLabel": "n/a",
        "staticMatchedLabel": "n/a",
        "staticMissingLabel": "-",
        "mode": "unknown",
        "stale": False,
        "snapshotAge": "n/a",
    }
    try:
        if os.path.isfile(health_path):
            with open(health_path, "r", encoding="utf-8") as hf:
                h = json.load(hf)
            if (
                isinstance(h, dict)
                and isinstance(h.get("total"), (int, float))
                and not isinstance(h.get("total"), bool)
                and isinstance(h.get("staticTotal"), (int, float))
                and not isinstance(h.get("staticTotal"), bool)
                and isinstance(h.get("staticMatched"), (int, float))
                and not isinstance(h.get("staticMatched"), bool)
                and isinstance(h.get("mode"), str)
            ):
                total = int(h["total"])
                static_total = int(h["staticTotal"])
                static_matched = int(h["staticMatched"])
                reg_ver = int(h["registryVersion"]) if isinstance(h.get("registryVersion"), (int, float)) else 1
                ondemand = max(0, total - static_total)
                pct = round((static_matched / static_total) * 100) if static_total > 0 else 0
                missing_list = h.get("staticMissing") if isinstance(h.get("staticMissing"), list) else []
                age_label, stale = format_snapshot_age(h.get("measuredAt"))
                runtime_health = {
                    "present": True,
                    "registryLabel": f"v{reg_ver} ({total} selectors: {static_total} static, {ondemand} on-demand)",
                    "staticMatchedLabel": f"{static_matched}/{static_total} ({pct}%)",
                    "staticMissingLabel": ", ".join(str(x) for x in missing_list) if missing_list else "-",
                    "mode": h["mode"],
                    "stale": stale,
                    "snapshotAge": age_label,
                }
    except Exception:
        pass

    theme_dir = os.path.join(resolved_user_data, "custom-theme")
    expected_user = get_current_username()
    dir_exists = False
    mode_label = "missing (expected 0700)"
    acl_label = "missing (expected current-user only)"
    owner_label = f"missing (expected {expected_user})"

    try:
        st = os.lstat(theme_dir)
        dir_exists = stat.S_ISDIR(st.st_mode)
        if os.name == "nt":
            acl_summary = "unavailable"
            try:
                proc = subprocess.run(["icacls", theme_dir], capture_output=True, text=True, check=False)
                lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
                user_line = next((ln for ln in lines if expected_user.lower() in ln.lower()), lines[0] if lines else "")
                m = re.search(r"(\([^)]+\)(?:\([^)]+\))*)", user_line)
                acl_summary = f"{expected_user}:{m.group(1)}" if m else (user_line or "unavailable")
            except Exception:
                pass
            acl_label = f"{acl_summary} (expected current-user only)"
            owner_label = f"{expected_user} (expected {expected_user})"
        else:
            mode_label = f"0{stat.S_IMODE(st.st_mode):03o} (expected 0700)"
            owner_label = f"{resolve_posix_owner(st.st_uid)} (expected {expected_user})"
    except Exception:
        pass

    payload_prefix = "none"
    integ_status = "missing"
    try:
        js_path = os.path.join(theme_dir, "current.js")
        css_path = os.path.join(theme_dir, "current.css")
        integ_path = os.path.join(theme_dir, "integrity.json")
        js_hash = sha256_file_hex(js_path) if os.path.isfile(js_path) else None
        css_hash = sha256_file_hex(css_path) if os.path.isfile(css_path) else None
        if js_hash:
            payload_prefix = js_hash[:12]
        elif css_hash:
            payload_prefix = css_hash[:12]
        if os.path.isfile(integ_path):
            with open(integ_path, "r", encoding="utf-8") as igf:
                integ = json.load(igf)
            files = integ.get("files") if isinstance(integ, dict) and isinstance(integ.get("files"), dict) else None
            if files is not None:
                all_ok = bool(js_hash or css_hash)
                for fname, actual in (("current.js", js_hash), ("current.css", css_hash)):
                    raw_exp = files.get(fname, "")
                    raw_exp = raw_exp if isinstance(raw_exp, str) else ""
                    exp_hex = raw_exp[7:].lower() if raw_exp.lower().startswith("sha256:") else raw_exp.lower()
                    if not actual and not raw_exp:
                        continue
                    if not actual or not re.fullmatch(r"[0-9a-f]{64}", exp_hex) or actual.lower() != exp_hex:
                        all_ok = False
                        break
                integ_status = "match" if all_ok else "mismatch"
    except Exception:
        pass

    sha_label = f"{'none' if payload_prefix == 'none' else payload_prefix + '...'} (integrity.json: {integ_status})"
    return {
        "userDataDir": resolved_user_data,
        "themeDir": theme_dir,
        "themeDirExists": dir_exists,
        "runtimeHealth": runtime_health,
        "injectionSurface": {
            "platform": platform.system().lower(),
            "themeDirModeLabel": mode_label,
            "themeDirAclLabel": acl_label,
            "themeDirOwnerLabel": owner_label,
            "payloadShaPrefix": payload_prefix,
            "integrityStatus": integ_status,
            "payloadShaLabel": sha_label,
        },
    }


def run_cli(argv=None, hook_body_path=DEFAULT_HOOK_BODY_PATH):
    args = list(sys.argv[1:] if argv is None else argv)
    try:
        if not args:
            print("用法: asar_patcher.py [manifest.json] <inspect [--json]|verify-patched|verify-clean|inject|strip|doctor|meta> [args...]", file=sys.stderr)
            return 1

        if args[0].endswith(".json") or os.path.sep in args[0] or (os.path.altsep and os.path.altsep in args[0]):
            manifest_path = args[0]
            rest = args[1:]
        else:
            manifest_path = DEFAULT_MANIFEST_PATH
            rest = args

        if not rest:
            print("用法: asar_patcher.py [manifest.json] <inspect [--json]|verify-patched|verify-clean|inject|strip|doctor|meta> [args...]", file=sys.stderr)
            return 1

        action = rest[0]
        target_asar = rest[1] if len(rest) > 1 else ""
        output_asar = rest[2] if len(rest) > 2 else ""

        cfg = get_engine_config(manifest_path, hook_body_path)
        manifest = cfg["manifest"]

        if action == "meta":
            key = target_asar
            if not key:
                print(json.dumps(manifest, indent=2, ensure_ascii=False))
                return 0
            if key not in manifest:
                print(f"manifest.json 中不存在字段: {key}", file=sys.stderr)
                return 1
            val = manifest[key]
            print(val if isinstance(val, str) else json.dumps(val, ensure_ascii=False))
            return 0

        if not target_asar:
            print(f"操作 {action} 需要提供目标 app.asar 路径", file=sys.stderr)
            return 1

        json_bytes, file_size, data_start, json_len, tree, u_path, u_node, off, sz, content = parse_asar(target_asar, cfg)
        detected_proto = detect_hook_protocol(content, cfg)
        protocol_mismatch = detected_proto is not None and detected_proto > SUPPORTED_PROTOCOL
        mismatch_line = (
            f"PROTOCOL_MISMATCH expected={SUPPORTED_PROTOCOL} actual={detected_proto} resolution=run-install-from-newer-release"
        )
        if protocol_mismatch and action in ("inject", "strip"):
            print(mismatch_line, file=sys.stderr)
            return 5
        has_current = cfg["hook_start"] in content and cfg["hook_end"] in content
        has_outdated = (not has_current) and bool(cfg["outdated_hook_re"].search(content))
        has_legacy = cfg["legacy_marker"] in content
        matched_anchor = find_anchor(content, cfg)
        has_anchor = matched_anchor is not None
        status = (
            "ANCHOR_MISSING"
            if not has_anchor
            else (
                cfg["current_patch_status"]
                if has_current
                else ("PATCHED_LEGACY" if (has_outdated or has_legacy) else "CLEAN")
            )
        )

        if action == "inspect":
            if protocol_mismatch:
                print(mismatch_line, file=sys.stderr)
            if output_asar == "--json":
                # Keep byte-identical with core/asar-patcher.js: compact JSON, same key order, exit 0 whenever it parses.
                print(
                    json.dumps(
                        {
                            "status": status,
                            "hasCurrentHook": has_current,
                            "hasOutdatedHook": has_outdated,
                            "hasLegacyHook": has_legacy,
                            "hasAnchor": has_anchor,
                        },
                        separators=(",", ":"),
                        ensure_ascii=False,
                    )
                )
                return 0
            if not has_anchor:
                print("ANCHOR_MISSING", file=sys.stderr)
                return 2
            print(
                cfg["current_patch_status"]
                if has_current
                else ("PATCHED_LEGACY" if (has_outdated or has_legacy) else "CLEAN")
            )
            return 0

        if action == "doctor":
            if protocol_mismatch:
                print(mismatch_line, file=sys.stderr)
            doc_json, doc_user_data_dir = parse_doctor_options(rest[2:])
            integ_ok = verify_integrity(target_asar, file_size, data_start, u_node)
            bounds_ok = verify_all_bounds(file_size, data_start, tree)
            fuses = inspect_host_fuses(target_asar, json_bytes, json_len)
            asar_sha16 = sha256_file_hex(target_asar)[:16]
            user_data_info = inspect_doctor_user_data(doc_user_data_dir) if doc_user_data_dir else None
            if doc_json:
                doc_report = {
                    "manifestVersion": manifest.get("version"),
                    "repo": manifest.get("repo"),
                    "hookVersion": cfg["hook_version"],
                    "platform": platform.system().lower(),
                    "arch": platform.machine(),
                    "pythonVersion": platform.python_version(),
                    "asarSize": file_size,
                    "asarSha256": asar_sha16,
                    "utilsPath": u_path,
                    "utilsSize": sz,
                    "status": status,
                    "matchedAnchor": matched_anchor,
                    "hasCurrentHook": has_current,
                    "hasOutdatedHook": has_outdated,
                    "hasLegacyHook": has_legacy,
                    "integrityOk": integ_ok,
                    "boundsOk": bounds_ok,
                    "fuses": fuses,
                }
                if user_data_info is not None:
                    doc_report["runtimeHealth"] = user_data_info["runtimeHealth"]
                    doc_report["injectionSurface"] = user_data_info["injectionSurface"]
                print(json.dumps(doc_report, separators=(",", ":"), ensure_ascii=False))
            else:
                run_as_node_flag = fuses.get("runAsNodeEnabled")
                run_as_node_label = "Enabled" if run_as_node_flag is True else ("Disabled" if run_as_node_flag is False else "Unavailable")
                fuse_flag = fuses.get("asarIntegrityValidationEnabled")
                fuse_label = "Enabled (BLOCKED)" if fuse_flag is True else ("Disabled (safe)" if fuse_flag is False else "Unavailable")
                plist_match = fuses.get("plistHeaderMatch")
                plist_label = (
                    "Match"
                    if plist_match is True
                    else (
                        "Mismatch (expected when patched)"
                        if (plist_match is False and str(status or "").startswith("PATCHED_"))
                        else ("Mismatch" if plist_match is False else "N/A")
                    )
                )
                print("--- Antigravity Theme Doctor (Python fallback) ---")
                print(f"Theme Version  : {manifest.get('version')} ({manifest.get('repo')})")
                print(f"Platform       : {platform.system()}/{platform.machine()} (Python {platform.python_version()})")
                print(f"ASAR Size      : {file_size} bytes (sha256:{asar_sha16}...)")
                print(f"Utils Entry    : {u_path} ({sz} bytes)")
                print(f"Patch Status   : {status}")
                print(f"Matched Anchor : {matched_anchor or '<NONE>'}")
                print(f"Integrity OK   : {integ_ok}")
                print(f"Bounds OK      : {bounds_ok}")
                print(f"Fuse RunAsNode : {run_as_node_label}")
                print(f"Fuse Integrity : {fuse_label}")
                print(f"Plist Hash     : {plist_label}")
                if user_data_info is not None:
                    rh = user_data_info["runtimeHealth"]
                    sf = user_data_info["injectionSurface"]
                    mode_display = f"{rh['mode']} (stale)" if rh["stale"] else rh["mode"]
                    print("--- Runtime Health ---")
                    print(f"Registry       : {rh['registryLabel']}")
                    print(f"Static Matched : {rh['staticMatchedLabel']}")
                    print(f"Static Missing : {rh['staticMissingLabel']}")
                    print(f"Mode           : {mode_display}")
                    print(f"Snapshot Age   : {rh['snapshotAge']}")
                    print("--- Injection Surface ---")
                    if os.name == "nt":
                        print(f"Theme Dir ACL  : {sf['themeDirAclLabel']}")
                    else:
                        print(f"Theme Dir Mode : {sf['themeDirModeLabel']}")
                    print(f"Theme Dir Owner: {sf['themeDirOwnerLabel']}")
                    print(f"Payload SHA256 : {sf['payloadShaLabel']}")
                print("--------------------------------------------------")
            fuse_safe = fuses.get("asarIntegrityValidationEnabled") is not True
            return 0 if (has_anchor and integ_ok and bounds_ok and fuse_safe) else 2

        if action == "verify-patched":
            if protocol_mismatch:
                print(mismatch_line, file=sys.stderr)
            integ_ok = verify_integrity(target_asar, file_size, data_start, u_node)
            bounds_ok = verify_all_bounds(file_size, data_start, tree)
            has_candidates = (
                "_ctCandidates" in content
                and ("require('node:path')" in content or "require('path')" in content)
                and "app.getPath('userData')" in content
            )
            if has_current and has_anchor and has_candidates and integ_ok and bounds_ok:
                print("VERIFY_OK")
                return 0
            print(
                f"VERIFY_FAILED: hook={str(has_current).lower()} anchor={str(has_anchor).lower()} candidates={str(has_candidates).lower()} integrity={str(integ_ok).lower()} bounds={str(bounds_ok).lower()}",
                file=sys.stderr,
            )
            return 1

        if action == "verify-clean":
            if protocol_mismatch:
                print(mismatch_line, file=sys.stderr)
            integ_ok = verify_integrity(target_asar, file_size, data_start, u_node)
            bounds_ok = verify_all_bounds(file_size, data_start, tree)
            if not has_current and not has_outdated and not has_legacy and has_anchor and integ_ok and bounds_ok:
                print("CLEAN_OK")
                return 0
            print(
                f"CLEAN_VERIFY_FAILED: current={str(has_current).lower()} outdated={str(has_outdated).lower()} legacy={str(has_legacy).lower()} anchor={str(has_anchor).lower()} integrity={str(integ_ok).lower()} bounds={str(bounds_ok).lower()}",
                file=sys.stderr,
            )
            return 1

        if action == "strip":
            if not output_asar:
                raise RuntimeError("strip 需要提供输出文件路径")
            clean_u = strip_hooks(content, cfg)
            if cfg["hook_start"] in clean_u or cfg["outdated_hook_re"].search(clean_u) or cfg["legacy_marker"] in clean_u:
                raise RuntimeError("剥离旧版钩子失败，内容仍有残留标记")

            def _verify_strip(tmp_path):
                _, c_fs, c_ds, _, c_tree, _, c_node, _, _, _ = parse_asar(tmp_path, cfg)
                if not verify_integrity(tmp_path, c_fs, c_ds, c_node) or not verify_all_bounds(c_fs, c_ds, c_tree):
                    raise RuntimeError("剥离后的 ASAR 完整性校验未通过")

            rebuild_asar_atomic(target_asar, output_asar, file_size, data_start, tree, u_node, off, sz, clean_u, _verify_strip)
            print("STRIP_OK")
            return 0

        if action == "inject":
            if not output_asar:
                raise RuntimeError("inject 需要提供输出文件路径")
            fuses = inspect_host_fuses(target_asar, json_bytes, json_len)
            if fuses.get("asarIntegrityValidationEnabled") is True:
                raise RuntimeError(
                    "检测到宿主启用了 Electron EnableEmbeddedAsarIntegrityValidation Fuse，修改 app.asar 将导致应用无法启动，已安全拒绝注入。"
                )
            clean_u = strip_hooks(content, cfg)
            anchor_to_use, anchor_source = find_anchor_with_source(clean_u, cfg)
            if not anchor_to_use:
                raise RuntimeError("未找到注入锚点（loadHubWindowUrl / win.loadURL）")
            hook_block = build_hook_block(manifest, cfg["hook_body"], anchor_source)
            new_u = clean_u.replace(anchor_to_use, anchor_to_use + hook_block, 1)

            def _verify_inject(tmp_path):
                _, c_fs, c_ds, _, c_tree, _, c_node, _, _, c_content = parse_asar(tmp_path, cfg)
                if (
                    cfg["hook_start"] not in c_content
                    or not verify_integrity(tmp_path, c_fs, c_ds, c_node)
                    or not verify_all_bounds(c_fs, c_ds, c_tree)
                ):
                    raise RuntimeError("注入后的临时 ASAR 完整性校验未通过")

            size_delta = rebuild_asar_atomic(target_asar, output_asar, file_size, data_start, tree, u_node, off, sz, new_u, _verify_inject)
            print(f"INJECT_OK:{size_delta}")
            return 0

        raise RuntimeError(f"未知操作: {action}")
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 1


def main(argv=None):
    return run_cli(argv)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    sys.exit(main(sys.argv[1:]))
