#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
command -v node >/dev/null || { echo '请先安装 Node.js 22 或更新版本。'; exit 1; }
exec node start.mjs --setup
