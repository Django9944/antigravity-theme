#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/maintenance-ops.sh (check-update, doctor, enable/disable auto-heal, auto-heal, update commands)"
    exit 0
fi

cmd_check_update() {
    local repo="${REPO:-Django9944/antigravity-theme}"
    local rel_url="${RELEASES_URL:-https://github.com/${repo}/releases/latest}"
    local cver="${CURRENT_VERSION:-v0.2.0}"
    info "$(msg info_checking_update "$repo")"
    local remote_tag="" published_at="" html_url="$rel_url" summary_text="" has_update=0

    if [ -f "${UPDATER_SCRIPT:-}" ] && probe_optional_js_runtime; then
        local upd_check_env
        upd_check_env="$(run_optional_updater check --platform macos --format env 2>/dev/null || true)"
        if [ -n "$upd_check_env" ]; then
            local _k _v
            while IFS='=' read -r _k _v; do
                case "$_k" in
                    REMOTE_TAG) remote_tag="$_v" ;;
                    PUBLISHED_AT) [ -n "$_v" ] && published_at="$_v" ;;
                    HTML_URL) [ -n "$_v" ] && html_url="$_v" ;;
                    HAS_UPDATE) [ "$_v" = "1" ] && has_update=1 || has_update=0 ;;
                    SUMMARY_LINE) summary_text="${summary_text:+${summary_text}$'\n'}${_v}" ;;
                esac
            done <<< "$upd_check_env"
            [ -n "$html_url" ] || html_url="$rel_url"
        fi
    fi

    if [ -z "$remote_tag" ]; then
        if ! command -v curl >/dev/null 2>&1; then
            die "$(msg err_missing_curl "$rel_url")"
        fi
        local api_url="https://api.github.com/repos/${repo}/releases/latest"
        local resp
        resp="$(curl -sL --max-time 10 -H "User-Agent: Antigravity-Theme-Updater" "$api_url" || true)"
        remote_tag="$(printf '%s' "$resp" | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        published_at="$(printf '%s' "$resp" | grep -m1 '"published_at"' | sed -E 's/.*"published_at"[[:space:]]*:[[:space:]]*"([^T"]+)".*/\1/' || true)"
        html_url="$(printf '%s' "$resp" | grep -m1 '"html_url"' | sed -E 's/.*"html_url"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        [ -n "$html_url" ] || html_url="$rel_url"
        [ -n "$published_at" ] || published_at="$(msg label_recent)"
        if [ -n "$remote_tag" ]; then
            local r_clean="${remote_tag#v}" c_clean="${cver#v}"
            r_clean="${r_clean#V}"
            c_clean="${c_clean#V}"
            if [ "$r_clean" != "$c_clean" ] && [ "$(printf '%s\n%s\n' "$c_clean" "$r_clean" | sort -V | tail -n1)" = "$r_clean" ]; then
                has_update=1
            fi
        fi
    fi

    if [ -z "$remote_tag" ]; then
        warn "$(msg warn_check_update_failed)"
        note_gray_indent "$(msg hint_open_browser)"
        printf '    '; note_cyan "$rel_url"
        exit 0
    fi

    if [ "$has_update" = "1" ]; then
        echo ""
        ok "$(msg ok_new_version "$remote_tag" "$cver")"
        note_gray_indent "$(msg label_published_at "${published_at:-$(msg label_recent)}")"
        if [ -n "$summary_text" ]; then
            echo ""
            note_yellow "$(msg label_release_notes)"
            note_gray "$summary_text"
        fi
        echo ""
        if [ "${NON_INTERACTIVE:-0}" -eq 0 ]; then
            local open_ans=""
            read -r -p "$(msg prompt_update_choice)" open_ans || open_ans="Y"
            if [ -z "$open_ans" ] || [[ "$open_ans" =~ ^[Yy] ]]; then
                exec bash "${INSTALLER_SELF:-$0}" --update ${CUSTOM_APP_PATH:+--app-path "$CUSTOM_APP_PATH"}
            elif [[ "$open_ans" =~ ^[Bb] ]]; then
                open "$html_url" >/dev/null 2>&1 || true
                ok "$(msg ok_browser_opened)"
            fi
        fi
    else
        ok "$(msg ok_up_to_date "$cver")"
    fi
    exit 0
}

cmd_doctor() {
    local app="${APP_PATH:-}"
    local app_ver="unknown"
    local plist_path="${app}/Contents/Info.plist"
    if [ -f "$plist_path" ] && command -v defaults >/dev/null 2>&1; then
        app_ver="$(defaults read "$plist_path" CFBundleShortVersionString 2>/dev/null || echo "unknown")"
    fi
    info "$(msg info_doctor_header "$app_ver" "${NODE_BIN:-unknown}")"
    local doctor_rc=0
    run_asar_engine doctor "${ASAR_PATH:-}" --user-data-dir "${USER_DATA_DIR:-}" || doctor_rc=$?
    print_autoheal_report || true
    exit "$doctor_rc"
}

cmd_disable_auto_heal() {
    ensure_write_lock_for_session "disable-auto-heal"
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_disable)"
        exit 0
    fi
    if ! remove_launch_agents; then
        ok "$(msg ok_agent_not_enabled)"
    fi
    exit 0
}

cmd_enable_auto_heal() {
    ensure_write_lock_for_session "enable-auto-heal"
    if engine_ops_allowed; then
        sync_engine_dir || die "$(msg err_engine_sync_abort)"
    fi
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_enable)"
        exit 0
    fi
    local escript="${ENGINE_SCRIPT:-}"
    [ -f "$escript" ] || die "$(msg err_engine_script_missing "$escript")"
    install_launch_agent || die "$(msg err_plist_write_abort "${LAUNCH_AGENT_PLIST:-}")"
    if cleanup_legacy_launch_agent; then
        ok "$(msg ok_agent_migrated_short "${LEGACY_LAUNCH_AGENT_LABEL:-}")"
    fi
    ok "$(msg ok_autoheal_enabled "${LAUNCH_AGENT_LABEL:-}")"
    note_gray_indent "$(msg label_watch_target "${ASAR_PATH:-}")"
    note_gray_indent "$(msg label_engine_script "$escript")"
    note_gray_indent "$(msg label_disable_cmd)"
    exit 0
}

cmd_auto_heal() {
    ensure_write_lock_for_session "auto-heal"
    local retry_delay inspect_rc=0 asar_state="" attempt reason
    retry_delay="$(autoheal_retry_delay)"
    for attempt in 1 2 3; do
        inspect_rc=0
        asar_state="$(run_asar_engine inspect "${ASAR_PATH:-}" 2>/dev/null)" || inspect_rc=$?
        if [ "$inspect_rc" -eq 0 ]; then
            break
        fi
        if [ "$inspect_rc" -eq 2 ]; then
            reason="$(msg reason_anchor_missing)"
        else
            reason="$(msg reason_asar_unparseable)"
        fi
        if [ "$attempt" -lt 3 ]; then
            warn "$(msg warn_ah_retry "$reason" "$attempt" "$retry_delay")"
            sleep "$retry_delay"
        else
            warn "$(msg warn_ah_retry_done "$reason" "$attempt")"
        fi
    done
    if [ "$inspect_rc" -eq 0 ] && [ "$asar_state" = "${EXPECTED_PATCH_STATE:-PATCHED_V4}" ]; then
        set_autoheal_result "OK"
        exit 0
    fi
    if [ "$inspect_rc" -eq 2 ]; then
        set_autoheal_result "ANCHOR_MISSING"
        warn "$(msg warn_ah_anchor_skip)"
        exit 2
    fi
    if [ "$inspect_rc" -ne 0 ]; then
        die "$(msg err_ah_unparseable)"
    fi
    info "$(msg info_ah_restoring "$asar_state")"
    NON_INTERACTIVE=1
    cmd_install
}

cmd_update() {
    local repo="${REPO:-Django9944/antigravity-theme}"
    local cver="${CURRENT_VERSION:-v0.2.0}"
    local sdir="${SCRIPT_DIR:-}"
    local udata="${USER_DATA_DIR:-}"
    local utdir="${USER_THEME_DIR:-}"
    [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ] || die "$(msg err_update_needs_node)"
    [ -f "${UPDATER_SCRIPT:-}" ] || die "$(msg err_missing_updater)"
    ensure_write_lock_for_session "update"
    if [ -n "${PAYLOAD_POLICY_ARG:-}" ]; then
        persist_prefs_payload_policy "$PAYLOAD_POLICY_ARG" || true
    fi
    local eff_policy="${PAYLOAD_POLICY_ARG:-$(read_prefs_payload_policy)}"
    info "$(msg info_upd_checking "$repo")"
    local check_env
    check_env="$(run_updater_node check --platform macos --format env)" || die "$(msg err_upd_check_failed)"
    local has_update="0" remote_tag="" summary_text="" _k _v
    while IFS='=' read -r _k _v; do
        case "$_k" in
            HAS_UPDATE) has_update="$_v" ;;
            REMOTE_TAG) remote_tag="$_v" ;;
            SUMMARY_LINE) summary_text="${summary_text:+${summary_text}$'\n'}${_v}" ;;
        esac
    done <<< "$check_env"
    if [ "$has_update" != "1" ]; then
        ok "$(msg ok_up_to_date "$cver")"
        exit 0
    fi
    if [ -n "$summary_text" ]; then
        echo ""
        note_yellow "$(msg label_upd_notes "$remote_tag")"
        note_gray "$summary_text"
        echo ""
    fi

    ensure_dir_writable_for_update "$sdir"
    ensure_dir_writable_for_update "$utdir"
    if engine_ops_allowed; then
        ensure_dir_writable_for_update "${ENGINE_DIR:-}"
    fi

    info "$(msg info_upd_downloading "$remote_tag")"
    TMP_UPD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ag-theme-update.XXXXXX")"
    local dl_rc=0 dl_env=""
    dl_env="$(run_updater_node download "$TMP_UPD_DIR" --platform macos --format env)" || dl_rc=$?
    if [ "$dl_rc" -ne 0 ]; then
        if [ "$dl_rc" -eq 4 ]; then
            die_code 4 "$(msg err_upd_dl_failed)"
        fi
        die "$(msg err_upd_dl_failed)"
    fi
    local staging_dir="" hook_changed="0" sig_ok="0" sig_key_id="" checksum_ok="0"
    while IFS='=' read -r _k _v; do
        case "$_k" in
            STAGING_DIR) staging_dir="$_v" ;;
            HOOK_CHANGED) hook_changed="$_v" ;;
            SIGNATURE_VERIFIED) sig_ok="$_v" ;;
            SIGNING_KEY_ID) sig_key_id="$_v" ;;
            CHECKSUM_VERIFIED) checksum_ok="$_v" ;;
        esac
    done <<< "$dl_env"
    if [ "$sig_ok" != "1" ] || [ "$checksum_ok" != "1" ]; then
        die_code 4 "$(msg err_upd_sig_failed)"
    fi
    ok "$(msg ok_upd_verified "${sig_key_id:-unknown}")"

    local asar_state
    asar_state="$(run_asar_engine inspect "${ASAR_PATH:-}" 2>/dev/null || echo "UNKNOWN")"
    if [ "$hook_changed" = "0" ] && [ "$asar_state" = "${EXPECTED_PATCH_STATE:-PATCHED_V4}" ]; then
        info "$(msg info_upd_hot)"
        local upd_apply_rc=0
        run_updater_node --policy "$eff_policy" apply --platform macos "$staging_dir" "$sdir" "$utdir" >/dev/null || upd_apply_rc=$?
        if [ "$upd_apply_rc" -ne 0 ]; then
            if [ "$upd_apply_rc" -eq 4 ] || [ "$upd_apply_rc" -eq 6 ]; then
                die_code "$upd_apply_rc" "$(msg err_payload_block_verify)"
            fi
            exit "$upd_apply_rc"
        fi
        fix_user_ownership "$udata"
        if [ -d "$utdir" ]; then
            chmod 700 "$utdir" 2>/dev/null || true
            [ -f "${utdir}/integrity.json" ] && chmod 600 "${utdir}/integrity.json" 2>/dev/null || true
            [ -f "${utdir}/prefs.json" ] && chmod 600 "${utdir}/prefs.json" 2>/dev/null || true
        fi
        refresh_engine_and_agents
        ok "$(msg ok_upd_hot_done "$cver" "$remote_tag")"
        exit 0
    fi

    info "$(msg info_upd_reinject "$hook_changed" "$asar_state")"
    local reinject_rc=0
    run_updater_node --policy "$eff_policy" apply --platform macos "$staging_dir" "$sdir" >/dev/null || reinject_rc=$?
    if [ "$reinject_rc" -ne 0 ]; then
        exit "$reinject_rc"
    fi
    rm -rf "$TMP_UPD_DIR"
    TMP_UPD_DIR=""
    release_write_lock
    local reexec_args=("--install" "--app-path" "${APP_PATH:-}" "--payload-policy=${eff_policy}")
    if [ "${NON_INTERACTIVE:-0}" -eq 1 ]; then
        reexec_args+=("--non-interactive")
    fi
    exec bash "${sdir}/install.sh" "${reexec_args[@]}"
}
