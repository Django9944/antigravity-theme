#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/autoheal-helper.sh (macOS Helper App builder, codesign validator, and ENGINE_DIR security gate)"
    exit 0
fi

AUTOHEAL_HELPER_BUNDLE_ID="com.django9944.antigravity-theme.autoheal-helper"

helper_app_path() {
    local edir="${ENGINE_DIR:-}"
    printf '%s/AntigravityThemeAutoHeal.app\n' "$(dirname "$edir")"
}

helper_app_plist_value() {
    local app="$1" key="$2" plist="${1}/Contents/Info.plist" val=""
    [ -f "$plist" ] || return 1
    if command -v plutil >/dev/null 2>&1; then
        val="$(plutil -extract "$key" raw -o - "$plist" 2>/dev/null || true)"
    fi
    if [ -z "$val" ]; then
        val="$(sed -n "/<key>${key}<\\/key>/{n;s/.*<string>\\(.*\\)<\\/string>.*/\\1/p;}" "$plist" 2>/dev/null | head -n 1 || true)"
    fi
    [ -n "$val" ] || return 1
    printf '%s\n' "$val"
}

helper_app_executable_name() {
    helper_app_plist_value "$1" "CFBundleExecutable"
}

helper_app_executable_path() {
    local app="$1" exec_name
    exec_name="$(helper_app_executable_name "$app")" || return 1
    printf '%s/Contents/MacOS/%s\n' "$app" "$exec_name"
}

helper_app_bundle_id() {
    helper_app_plist_value "$1" "CFBundleIdentifier"
}

helper_app_is_valid() {
    local app="${1:-}" bid="" exec_path=""
    [ -n "$app" ] && [ -d "$app" ] && [ ! -L "$app" ] || return 1
    bid="$(helper_app_bundle_id "$app" || true)"
    [ "$bid" = "$AUTOHEAL_HELPER_BUNDLE_ID" ] || return 1
    exec_path="$(helper_app_executable_path "$app" || true)"
    [ -n "$exec_path" ] && [ -x "$exec_path" ] || return 1
    if [ "$(uname -s 2>/dev/null || echo '')" != "Darwin" ]; then
        return 0
    fi
    command -v codesign >/dev/null 2>&1 || return 1
    codesign --verify --deep --strict "$app" >/dev/null 2>&1
}

helper_app_is_legacy() {
    local app="${1:-}" exec_path="" ver="" build_ver=""
    [ -n "$app" ] && [ -d "$app" ] && [ ! -L "$app" ] || return 1
    exec_path="$(helper_app_executable_path "$app" || true)"
    if [ -n "$exec_path" ] && [ -f "$exec_path" ] && LC_ALL=C grep -Fq '.helper-deferred' "$exec_path" 2>/dev/null; then
        return 0
    fi
    ver="$(helper_app_plist_value "$app" "CFBundleShortVersionString" || true)"
    build_ver="$(helper_app_plist_value "$app" "CFBundleVersion" || true)"
    [ "$ver" = "1.0.0" ] && [ "$build_ver" = "1" ]
}

write_helper_info_plist() {
    local plist="$1" exec_name="$2" pure_ver
    pure_ver="${CURRENT_VERSION:-0.5.0}"
    pure_ver="${pure_ver#v}"
    pure_ver="${pure_ver#V}"
    pure_ver="$(version_token_or_unknown "$pure_ver")"
    cat <<PLIST_EOF > "$plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key>
    <string>$(xml_escape "$exec_name")</string>
    <key>CFBundleIdentifier</key>
    <string>$(xml_escape "$AUTOHEAL_HELPER_BUNDLE_ID")</string>
    <key>CFBundleName</key>
    <string>AntigravityThemeAutoHeal</string>
    <key>CFBundleDisplayName</key>
    <string>AntigravityThemeAutoHeal</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>$(xml_escape "$pure_ver")</string>
    <key>CFBundleVersion</key>
    <string>$(xml_escape "$pure_ver")</string>
    <key>LSBackgroundOnly</key>
    <true/>
    <key>LSUIElement</key>
    <true/>
</dict>
</plist>
PLIST_EOF
}

build_helper_app_clang() {
    local tmp_app="$1"
    local macos_dir="${tmp_app}/Contents/MacOS"
    local src_dir="" c_src="" bin_out="${macos_dir}/AntigravityThemeAutoHeal"
    mkdir -p "$macos_dir" || return 1
    src_dir="$(mktemp -d "${TMPDIR:-/tmp}/ag-helper-main.XXXXXX")" || return 1
    c_src="${src_dir}/main.c"
    cat <<'C_EOF' > "$c_src"
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(void) {
    const char *home = getenv("HOME");
    if (!home || home[0] == '\0') {
        return 1;
    }
    char script_path[PATH_MAX];
    int n = snprintf(
        script_path,
        sizeof(script_path),
        "%s/Library/Application Support/antigravity-theme/engine/install.sh",
        home
    );
    if (n <= 0 || (size_t)n >= sizeof(script_path)) {
        return 1;
    }
    execl("/bin/bash", "/bin/bash", script_path, "--auto-heal", (char *)NULL);
    return 127;
}
C_EOF
    if ! clang -O2 -Wall -Wextra -o "$bin_out" "$c_src" >/dev/null 2>&1; then
        rm -rf "$src_dir"
        return 1
    fi
    rm -rf "$src_dir"
    chmod 755 "$bin_out" || return 1
    write_helper_info_plist "${tmp_app}/Contents/Info.plist" "AntigravityThemeAutoHeal"
}

build_helper_app_osacompile() {
    local tmp_app="$1" osa_bin="/usr/bin/osacompile" src_dir="" scpt="" plist="" pure_ver=""
    if [ ! -x "$osa_bin" ]; then
        osa_bin="$(command -v osacompile 2>/dev/null || true)"
    fi
    [ -n "$osa_bin" ] && [ -x "$osa_bin" ] || return 1
    src_dir="$(mktemp -d "${TMPDIR:-/tmp}/ag-helper-osa.XXXXXX")" || return 1
    scpt="${src_dir}/main.applescript"
    cat <<'OSA_EOF' > "$scpt"
set scriptPath to (POSIX path of (path to home folder)) & "Library/Application Support/antigravity-theme/engine/install.sh"
do shell script "/bin/bash " & quoted form of scriptPath & " --auto-heal"
OSA_EOF
    if ! "$osa_bin" -o "$tmp_app" "$scpt" >/dev/null 2>&1; then
        rm -rf "$src_dir"
        return 1
    fi
    rm -rf "$src_dir"
    plist="${tmp_app}/Contents/Info.plist"
    [ -f "$plist" ] || return 1
    pure_ver="${CURRENT_VERSION:-0.5.0}"
    pure_ver="${pure_ver#v}"
    pure_ver="${pure_ver#V}"
    pure_ver="$(version_token_or_unknown "$pure_ver")"
    plutil -replace CFBundleIdentifier -string "$AUTOHEAL_HELPER_BUNDLE_ID" "$plist" &&
        plutil -replace CFBundleName -string "AntigravityThemeAutoHeal" "$plist" &&
        plutil -replace CFBundleShortVersionString -string "$pure_ver" "$plist" &&
        plutil -replace CFBundleVersion -string "$pure_ver" "$plist" &&
        plutil -replace LSBackgroundOnly -bool true "$plist" &&
        plutil -replace LSUIElement -bool true "$plist"
}

build_helper_app_posix_sandbox() {
    local tmp_app="$1"
    local macos_dir="${tmp_app}/Contents/MacOS"
    local bin_out="${macos_dir}/AntigravityThemeAutoHeal"
    mkdir -p "$macos_dir" || return 1
    cat <<'SH_EOF' > "$bin_out"
#!/usr/bin/env bash
exec /bin/bash "${HOME}/Library/Application Support/antigravity-theme/engine/install.sh" --auto-heal
SH_EOF
    chmod 755 "$bin_out" || return 1
    write_helper_info_plist "${tmp_app}/Contents/Info.plist" "AntigravityThemeAutoHeal"
}

ensure_autoheal_helper_app() {
    local force_rebuild="${1:-0}"
    local app parent tmp_app old_app="" is_darwin=0
    app="$(helper_app_path)"
    if [ "$force_rebuild" != "1" ] && helper_app_is_valid "$app" && ! helper_app_is_legacy "$app"; then
        return 0
    fi
    [ "$(uname -s 2>/dev/null || echo '')" = "Darwin" ] && is_darwin=1
    parent="$(dirname "$app")"
    ensure_user_dir "$parent" || return 1
    tmp_app="${parent}/.AntigravityThemeAutoHeal.tmp.$$.app"
    rm -rf "$tmp_app"
    if [ "$is_darwin" -eq 0 ]; then
        build_helper_app_posix_sandbox "$tmp_app" || {
            rm -rf "$tmp_app"
            return 1
        }
    elif [ "${AG_HELPER_FORCE_OSACOMPILE:-0}" != "1" ] && xcode-select -p >/dev/null 2>&1 && command -v clang >/dev/null 2>&1; then
        build_helper_app_clang "$tmp_app" || {
            rm -rf "$tmp_app"
            return 1
        }
    else
        build_helper_app_osacompile "$tmp_app" || {
            rm -rf "$tmp_app"
            return 1
        }
    fi
    if [ "$is_darwin" -eq 1 ]; then
        if ! command -v codesign >/dev/null 2>&1 ||
            ! codesign --force --deep --identifier "$AUTOHEAL_HELPER_BUNDLE_ID" -s - "$tmp_app" >/dev/null 2>&1 ||
            ! codesign --verify --deep --strict "$tmp_app" >/dev/null 2>&1; then
            rm -rf "$tmp_app"
            return 1
        fi
    fi
    if [ -e "$app" ] || [ -L "$app" ]; then
        old_app="${parent}/.AntigravityThemeAutoHeal.old.$$.app"
        rm -rf "$old_app"
        if ! mv "$app" "$old_app"; then
            rm -rf "$tmp_app"
            return 1
        fi
    fi
    if ! mv "$tmp_app" "$app"; then
        if [ -n "$old_app" ] && [ -e "$old_app" ]; then
            mv "$old_app" "$app" || true
        fi
        rm -rf "$tmp_app"
        return 1
    fi
    [ -n "$old_app" ] && rm -rf "$old_app"
    rm -f "${parent}/.helper-deferred"
    fix_user_ownership "$app"
    return 0
}

remove_autoheal_helper_app() {
    local app parent
    app="$(helper_app_path)"
    if [ -e "$app" ] || [ -L "$app" ]; then
        rm -rf "$app"
        parent="$(dirname "$app")"
        if [ -z "${AG_ENGINE_DIR:-}" ]; then
            rmdir "$parent" 2>/dev/null || true
        fi
        return 0
    fi
    return 1
}

verify_engine_dir_secure() {
    local edir="${ENGINE_DIR:-}" expected_uid actual_uid="unknown" actual_mode="missing"
    expected_uid="$(launchd_uid)"
    if [ -z "$edir" ] || [ ! -d "$edir" ] || [ -L "$edir" ]; then
        if [ -L "$edir" ]; then actual_mode="symlink"; fi
    else
        if stat -f '%Lp' "$edir" >/dev/null 2>&1; then
            actual_mode="$(stat -f '%Lp' "$edir" 2>/dev/null || echo unknown)"
            actual_uid="$(stat -f '%u' "$edir" 2>/dev/null || echo unknown)"
        else
            actual_mode="$(stat -c '%a' "$edir" 2>/dev/null || echo unknown)"
            actual_uid="$(stat -c '%u' "$edir" 2>/dev/null || echo unknown)"
        fi
        if [ "$actual_mode" = "700" ] && [ "$actual_uid" = "$expected_uid" ]; then
            return 0
        fi
    fi
    if ensure_user_dir "${USER_DATA_DIR:-}" 2>/dev/null; then
        rotate_autoheal_log
        printf '%s event=autoheal.unsafe_engine_dir path=%s mode=%s owner=%s expectedOwner=%s\n' \
            "$(autoheal_timestamp)" "$edir" "$actual_mode" "$actual_uid" "$expected_uid" >> "${AUTOHEAL_LOG:-}" 2>/dev/null || true
        fix_user_ownership "${AUTOHEAL_LOG:-}"
    fi
    warn "$(msg warn_unsafe_engine_dir "$edir" "$actual_mode")"
    return 1
}

cmd_rebuild_auto_heal_helper() {
    ensure_write_lock_for_session "rebuild-auto-heal-helper"
    if engine_ops_allowed; then
        sync_engine_dir || die "$(msg err_engine_sync_abort)"
    fi
    ensure_autoheal_helper_app 1 || die "$(msg err_helper_app_build)"
    if agent_ops_allowed && [ -f "${LAUNCH_AGENT_HELPER_PLIST:-}" ]; then
        install_launch_agent || warn "$(msg warn_agent_migrate_failed)"
    fi
    ok "$(msg ok_helper_rebuilt "$(helper_app_path)")"
    note_gray_indent "$(msg label_tcc_app_management_hint)"
    exit 0
}
