#!/bin/bash
set -eu
cd "$(dirname "$0")"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) ;;
  *) echo '请在配备 Apple 芯片的 Mac 上使用这个安装包。' >&2; exit 1 ;;
esac
cli="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
if [ ! -x "$cli" ]; then
  cli="$(command -v codex || true)"
fi
if [ -z "$cli" ]; then
  echo '未找到 Codex 命令行。请安装最新版 ChatGPT 桌面端或 Codex CLI。' >&2
  exit 1
fi
if [ ! -x "./plugins/dchat-lite/bin/dchat-lite" ]; then
  echo '未找到可执行的 DChat Lite，请解压整个 macOS 插件包后重试。' >&2
  exit 1
fi
"$cli" plugin marketplace add "$PWD"
"$cli" plugin add dchat-lite@dchat-local
echo '已安装。请保留本目录，重新打开桌面端后在新会话中输入「打开 DChat Lite」。'
