#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
echo "============================================"
case "${AGT_LANG:-${LANG:-}}" in
    zh*) echo "  Antigravity Theme - macOS 卸载程序" ;;
    *)   echo "  Antigravity Theme - macOS Uninstaller" ;;
esac
echo "============================================"
bash "./install.sh" --uninstall "$@"
EXIT_CODE=$?
echo ""
case "${AGT_LANG:-${LANG:-}}" in
    zh*) read -r -p "按回车键关闭窗口..." _ || true ;;
    *)   read -r -p "Press Enter to close this window..." _ || true ;;
esac
exit $EXIT_CODE
