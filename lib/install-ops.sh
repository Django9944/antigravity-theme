#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/install-ops.sh (Uninstall and install orchestration commands)"
    exit 0
fi

run_uninstaller_asar_phase() {
    local apath="${ASAR_PATH:-}"
    local bpath="${BACKUP_PATH:-}"
    local bmeta="${BACKUP_META_PATH:-}"
    local inspect_json
    inspect_json="$(run_asar_engine inspect "$apath" --json)" || die "$(msg err_uninst_unparseable)"
    local has_hook=0 hook_flag flag_val
    for hook_flag in hasCurrentHook hasOutdatedHook hasLegacyHook; do
        flag_val="$(json_bool_field "$inspect_json" "$hook_flag")" || die "$(msg err_uninst_bad_inspect)"
        if [ "$flag_val" = "true" ]; then
            has_hook=1
        fi
    done

    if [ "$has_hook" -eq 1 ]; then
        local tmp_restore="${apath}.restore.tmp" strip_rc=0
        rm -f "$tmp_restore"
        run_asar_engine strip "$apath" "$tmp_restore" >/dev/null || strip_rc=$?
        if [ "$strip_rc" -eq 5 ]; then
            rm -f "$tmp_restore"
            die_code 5 "$(msg err_protocol_mismatch)"
        fi
        if [ "$strip_rc" -eq 0 ] && run_asar_engine verify-clean "$tmp_restore" >/dev/null; then
            replace_asar_atomically "$tmp_restore"
            remove_stock_backup
            ok "$(msg ok_uninst_stripped)"
        else
            rm -f "$tmp_restore"
            warn "$(msg warn_uninst_strip_failed)"
            if ! stock_backup_matches_host; then
                die "$(msg err_uninst_no_safe_bak)"
            fi
            if restore_from_stock_backup_tmp "$tmp_restore"; then
                replace_asar_atomically "$tmp_restore"
                remove_stock_backup
                ok "$(msg ok_uninst_restored_bak)"
            else
                rm -f "$tmp_restore"
                die "$(msg err_uninst_bak_corrupt)"
            fi
        fi
    elif [ -f "$bpath" ] || [ -f "$bmeta" ]; then
        remove_stock_backup
        warn "$(msg warn_uninst_no_hook_stale)"
    else
        ok "$(msg ok_uninst_already_clean)"
    fi
}

cmd_uninstall() {
    ensure_target_writable_or_sudo
    check_and_quit_running_app
    ensure_write_lock_for_session "uninstall"
    info "$(msg info_uninstalling)"

    run_uninstaller_asar_phase

    local app_tdir="${APP_THEME_DIR:-}"
    local utdir="${USER_THEME_DIR:-}"
    local udata="${USER_DATA_DIR:-}"
    if [ -d "$app_tdir" ]; then
        rm -rf "$app_tdir"
        ok "$(msg ok_deleted_path "$app_tdir")"
    fi

    if { ! is_sandbox_app_path || [ -n "${AG_USER_DATA_DIR:-}" ]; }; then
        rm -f "${udata}/custom-theme-health.json" "${udata}/autoheal-notify.state" "${udata}/custom-theme-autoheal.state" 2>/dev/null || true
        if [ -d "$utdir" ]; then
            rm -f "${utdir}/current.css" "${utdir}/current.js" "${utdir}/integrity.json" 2>/dev/null || true
            rm -rf "${utdir}"/.staging.* "${utdir}"/.rollback.* 2>/dev/null || true
            rmdir "$utdir" 2>/dev/null || true
            ok "$(msg ok_deleted_path "$utdir")"
        fi
    fi
    if agent_ops_allowed; then
        remove_launch_agents || true
    fi
    if engine_ops_allowed; then
        remove_autoheal_helper_app || true
        if remove_engine_dir; then
            ok "$(msg ok_deleted_engine "${ENGINE_DIR:-}")"
        fi
    fi

    echo ""
    ok "$(msg ok_uninst_done)"
    exit 0
}

prepare_install_stock_backup() {
    local apath="${ASAR_PATH:-}"
    local bdir="${BACKUP_DIR:-}"
    local bpath="${BACKUP_PATH:-}"
    local bmeta="${BACKUP_META_PATH:-}"
    local asar_state
    asar_state="$(run_asar_engine inspect "$apath")" || die "$(msg err_inst_unparseable)"

    mkdir -p "$bdir"
    fix_user_ownership "$bdir"

    if [ "$asar_state" = "CLEAN" ]; then
        if [ -f "$bpath" ]; then
            local cur_hash bak_hash
            cur_hash="$(file_sha256 "$apath")"
            bak_hash="$(file_sha256 "$bpath")"
            if [ "$cur_hash" != "$bak_hash" ]; then
                write_stock_backup_atomically "$apath"
                ok "$(msg ok_bak_refreshed "$bpath")"
            else
                if [ ! -f "$bmeta" ]; then
                    write_stock_backup_metadata
                fi
                ok "$(msg ok_bak_verified "$bpath")"
            fi
        else
            write_stock_backup_atomically "$apath"
            ok "$(msg ok_bak_created "$bpath")"
        fi
        return 0
    fi

    local need_heal=0
    if [ ! -f "$bpath" ]; then
        need_heal=1
    else
        local bak_state
        bak_state="$(run_asar_engine inspect "$bpath" 2>/dev/null || echo "ERROR")"
        if [ "$bak_state" != "CLEAN" ]; then
            need_heal=1
        fi
    fi

    if [ "$need_heal" -eq 1 ]; then
        info "$(msg info_bak_healing)"
        local tmp_stock="${bpath}.tmp.$$" heal_strip_rc=0
        rm -f "$tmp_stock"
        run_asar_engine strip "$apath" "$tmp_stock" >/dev/null || heal_strip_rc=$?
        if [ "$heal_strip_rc" -eq 5 ]; then
            rm -f "$tmp_stock"
            die_code 5 "$(msg err_protocol_mismatch)"
        fi
        if [ "$heal_strip_rc" -eq 0 ] && run_asar_engine verify-clean "$tmp_stock" >/dev/null; then
            if ! mv -f "$tmp_stock" "$bpath"; then
                rm -f "$tmp_stock"
                die "$(msg err_bak_heal_replace "$bpath")"
            fi
            fix_user_ownership "$bpath"
            write_stock_backup_metadata
            ok "$(msg ok_bak_healed "$bpath")"
        else
            rm -f "$tmp_stock"
            die "$(msg err_bak_heal_failed "$bpath")"
        fi
    else
        if [ ! -f "$bmeta" ]; then
            write_stock_backup_metadata
        fi
        ok "$(msg ok_bak_ok "$bpath")"
    fi
}

cmd_install() {
    ensure_target_writable_or_sudo
    check_and_quit_running_app
    ensure_write_lock_for_session "install"

    local udata="${USER_DATA_DIR:-}"
    local utdir="${USER_THEME_DIR:-}"
    local app_tdir="${APP_THEME_DIR:-}"
    local apath="${ASAR_PATH:-}"

    if [ -n "${PAYLOAD_POLICY_ARG:-}" ]; then
        persist_prefs_payload_policy "$PAYLOAD_POLICY_ARG" || die "$(msg err_persist_prefs)"
    fi
    local eff_policy="${PAYLOAD_POLICY_ARG:-$(read_prefs_payload_policy)}"
    local eff_ah_mode
    eff_ah_mode="$(effective_autoheal_mode)"

    prepare_install_stock_backup

    ensure_user_dir "$utdir" || die "$(msg err_payload_stage_fail)"
    fix_user_ownership "$udata"
    chmod 700 "$utdir" 2>/dev/null || true
    if [ "${AUTO_HEAL_RUN:-0}" -eq 0 ]; then
        persist_prefs_autoheal "$eff_ah_mode" "" "keep" || die "$(msg err_persist_prefs)"
    fi

    STAGING_PAYLOAD_DIR="${utdir}/.staging.$$"
    ROLLBACK_PAYLOAD_DIR="${utdir}/.rollback.$$"
    rm -rf "$STAGING_PAYLOAD_DIR" "$ROLLBACK_PAYLOAD_DIR"

    if ! stage_and_deploy_payloads; then
        rollback_deployed_payloads
        die "$(msg err_payload_stage_fail)"
    fi

    fix_user_ownership "$utdir"
    chmod 700 "$utdir" 2>/dev/null || true
    chmod 600 "${utdir}/integrity.json" 2>/dev/null || true
    [ -f "${utdir}/prefs.json" ] && chmod 600 "${utdir}/prefs.json" 2>/dev/null || true

    if [ "$eff_policy" = "block" ]; then
        if is_sandbox_app_path && [ "${AG_TEST_SIMULATE_TAMPER:-0}" = "1" ]; then
            printf '\n/* tampered */\n' >> "${utdir}/current.js" 2>/dev/null || true
        fi
        if ! verify_deployed_payloads; then
            rollback_deployed_payloads
            die_code 6 "$(msg err_payload_block_verify)"
        fi
    fi

    rm -rf "$ROLLBACK_PAYLOAD_DIR" 2>/dev/null || true
    if [ -d "$app_tdir" ]; then
        rm -rf "$app_tdir"
        ok "$(msg ok_legacy_app_theme_cleaned "$app_tdir")"
    fi
    ok "$(msg ok_payloads_deployed "$utdir")"

    local tmp_asar="${apath}.tmp.$$" inject_rc=0 inject_out=""
    rm -f "$tmp_asar"
    inject_out="$(run_asar_engine inject "$apath" "$tmp_asar")" || inject_rc=$?
    if [ "$inject_rc" -eq 5 ]; then
        rm -f "$tmp_asar"
        die_code 5 "$(msg err_protocol_mismatch)"
    fi
    if [ "$inject_rc" -eq 0 ]; then
        if run_asar_engine verify-patched "$tmp_asar" >/dev/null 2>&1; then
            if mv -f "$tmp_asar" "$apath"; then
                ok "$(msg ok_injected "${inject_out#INJECT_OK:}")"
            else
                rm -f "$tmp_asar"
                die "$(msg err_inject_replace)"
            fi
        else
            rm -f "$tmp_asar"
            die "$(msg err_inject_tmp_verify)"
        fi
    else
        rm -f "$tmp_asar"
        die "$(msg err_inject_build)"
    fi

    if run_asar_engine verify-patched "$apath" >/dev/null 2>&1; then
        ok "$(msg ok_final_verify)"
    else
        rollback_asar_from_stock
    fi

    if [ "${AUTO_HEAL_RUN:-0}" -eq 0 ]; then
        refresh_engine_and_agents "$eff_ah_mode"
    fi
    set_autoheal_result "HEALED"
    rm -f "${AUTOHEAL_STATE:-}" "${udata}/custom-theme-autoheal.state" 2>/dev/null || true

    echo ""
    note_cyan "$(msg banner_done_title)"
    printf '%s\n' "$(msg banner_done_body)"
    printf '%s\n' "$(msg banner_done_uninstall)"
    note_cyan "$(msg banner_done_footer)"

    prompt_relaunch_app
}
