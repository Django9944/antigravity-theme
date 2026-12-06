#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/backup.sh (Atomic stock backup, metadata verification, and ASAR swap)"
    exit 0
fi

write_stock_backup_metadata() {
    local bpath="${BACKUP_PATH:-}"
    local bmeta="${BACKUP_META_PATH:-}"
    local sha_re='^[0-9a-f]{64}$'
    local size_re='^[0-9]+$'
    local sha size tmp_meta
    sha="$(file_sha256 "$bpath")" || sha=""
    size="$(wc -c < "$bpath" | tr -d '[:space:]')" || size=""
    if ! [[ $sha =~ $sha_re ]] || ! [[ $size =~ $size_re ]]; then
        rm -f "$bmeta"
        warn "$(msg warn_meta_skip)"
        return 0
    fi
    tmp_meta="${bmeta}.tmp"
    if {
        printf '{\n'
        printf '  "hostVersion": "%s",\n' "$(read_host_version)"
        printf '  "asarSha256": "%s",\n' "$sha"
        printf '  "sizeBytes": %s,\n' "$size"
        printf '  "createdAt": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        printf '  "themeVersion": "%s",\n' "$(version_token_or_unknown "${CURRENT_VERSION:-}")"
        printf '  "hookVersion": "%s"\n' "$(version_token_or_unknown "${HOOK_VERSION:-}")"
        printf '}\n'
    } > "$tmp_meta" && mv -f "$tmp_meta" "$bmeta"; then
        fix_user_ownership "$bmeta"
    else
        rm -f "$tmp_meta" "$bmeta"
        warn "$(msg warn_meta_skip)"
    fi
}

remove_stock_backup() {
    rm -f "${BACKUP_PATH:-}" "${BACKUP_META_PATH:-}"
}

write_stock_backup_atomically() {
    local src="${1:-${ASAR_PATH:-}}"
    local bpath="${BACKUP_PATH:-}"
    local sha_re='^[0-9a-f]{64}$'
    local src_hash tmp_bak tmp_hash
    src_hash="$(file_sha256 "$src" 2>/dev/null || true)"
    if ! [[ $src_hash =~ $sha_re ]]; then
        die "$(msg err_sha_backup "$src")"
    fi
    tmp_bak="${bpath}.tmp.$$"
    rm -f "$tmp_bak"
    if ! cp -f "$src" "$tmp_bak" 2>/dev/null; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_tmp_write "$bpath")"
    fi
    tmp_hash="$(file_sha256 "$tmp_bak" 2>/dev/null || true)"
    if [ "$tmp_hash" != "$src_hash" ]; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_sha_mismatch)"
    fi
    if ! mv -f "$tmp_bak" "$bpath"; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_replace "$bpath")"
    fi
    fix_user_ownership "$bpath"
    write_stock_backup_metadata
}

stock_backup_matches_host() {
    local bpath="${BACKUP_PATH:-}"
    local bmeta="${BACKUP_META_PATH:-}"
    local ver_re='^[0-9A-Za-z.+-]+$'
    local sha_re='^[0-9a-f]{64}$'
    local meta_ver meta_sha host_ver backup_sha
    STOCK_META_SHA=""
    if [ ! -f "$bpath" ]; then
        warn "$(msg warn_bak_missing "$bpath")"
        return 1
    fi
    if [ ! -f "$bmeta" ]; then
        warn "$(msg warn_bak_meta_missing "$bmeta")"
        return 1
    fi
    meta_ver="$(read_json_string_field "$bmeta" hostVersion)"
    meta_sha="$(read_json_string_field "$bmeta" asarSha256)"
    host_ver="$(read_host_version)"
    if ! [[ $meta_ver =~ $ver_re ]] || [ "$meta_ver" = "unknown" ] || [ "$meta_ver" != "$host_ver" ]; then
        warn "$(msg warn_bak_ver_mismatch "${meta_ver:-unknown}" "$host_ver")"
        return 1
    fi
    backup_sha="$(file_sha256 "$bpath")" || backup_sha=""
    if ! [[ $meta_sha =~ $sha_re ]] || [ "$backup_sha" != "$meta_sha" ]; then
        warn "$(msg warn_bak_sha_mismatch)"
        return 1
    fi
    if ! run_asar_engine verify-clean "$bpath" >/dev/null; then
        warn "$(msg warn_bak_verify_clean)"
        return 1
    fi
    STOCK_META_SHA="$meta_sha"
    return 0
}

replace_asar_atomically() {
    local src="$1"
    if ! mv -f "$src" "${ASAR_PATH:-}"; then
        rm -f "$src"
        die "$(msg err_replace_asar)"
    fi
}

restore_from_stock_backup_tmp() {
    local dest="$1"
    local bpath="${BACKUP_PATH:-}"
    cp -f "$bpath" "$dest" \
        && run_asar_engine verify-clean "$dest" >/dev/null \
        && [ "$(file_sha256 "$dest")" = "${STOCK_META_SHA:-}" ]
}

rollback_asar_from_stock() {
    local apath="${ASAR_PATH:-}"
    local bpath="${BACKUP_PATH:-}"
    if [ -f "$bpath" ]; then
        local tmp_rollback="${apath}.rollback.tmp.$$"
        local bak_hash
        bak_hash="$(file_sha256 "$bpath" 2>/dev/null || true)"
        rm -f "$tmp_rollback"
        if cp -f "$bpath" "$tmp_rollback" \
            && [ -n "$bak_hash" ] \
            && [ "$(file_sha256 "$tmp_rollback" 2>/dev/null || true)" = "$bak_hash" ] \
            && mv -f "$tmp_rollback" "$apath"; then
            warn "$(msg warn_rolled_back)"
            die "$(msg err_final_rolled_back)"
        else
            rm -f "$tmp_rollback"
            die "$(msg err_final_rollback_failed "$bpath" "$apath")"
        fi
    fi
    die "$(msg err_final_no_backup)"
}
