#!/bin/bash
set -eu
cd "$(dirname "$0")"
dsh="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
if [[ ! -x "$dsh" ]]; then dsh="$(command -v dsh || true)"; fi
if [[ ! -x "$dsh" || ! -x ./bin/dchat-lite ]]; then
    echo '请先安装 DSH，并将整个 DChat Lite 插件解压到固定位置。' >&2
    exit 1
fi
"$dsh" plugin --profile desktop add "$PWD"
echo '请保留插件目录，重启 DSH 后点击侧栏 DChat Lite。'
