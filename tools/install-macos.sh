#!/bin/bash
# Run from a trusted source checkout: bash tools/install-macos.sh [codex|dsh]
set -euo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]] || fail '需要 Apple 芯片的 Mac。'
[[ $# -le 1 ]] || fail 'Usage: bash tools/install-macos.sh [codex|dsh]'
[[ -n "$HOME" && "$HOME" == /* ]] || fail '未找到当前用户的主目录。'
version=v0.7.1
root="$(cd "$(dirname "$0")/.." && pwd -P)"
release="$root/release"
files=(Install.command README.md Usage.md)
case "${1:-codex}" in
    codex)
        target=Codex
        binary=plugins/dchat-lite/bin/dchat-lite
        files+=(
            .agents/plugins/marketplace.json
            plugins/dchat-lite/.codex-plugin/plugin.json
            plugins/dchat-lite/.mcp.json
            plugins/dchat-lite/assets/mark.svg
            plugins/dchat-lite/skills/dchat-lite/SKILL.md
            plugins/dchat-lite/skills/dchat-lite/agents/openai.yaml
            plugins/dchat-lite/skills/mobile-brief/SKILL.md
            plugins/dchat-lite/skills/mobile-brief/agents/openai.yaml
        )
        ;;
    dsh)
        target=DSH
        binary=bin/dchat-lite
        files+=(client.js cordis.patch.yml index.js package.json locale/en.json locale/zh.json mobile/dsh-wallet.mjs mobile/wallet-link.mjs)
        ;;
    *) fail 'Usage: bash tools/install-macos.sh [codex|dsh]' ;;
esac
files+=("$binary")
name="DeepChat-$target-Mac-arm64"
asset="$name.zip"
digest="$(awk -v file="$asset" 'NF==2 && $2==file { print $1 }' "$release/SHA256SUMS")"
[[ "$digest" =~ ^[a-f0-9]{64}$ ]] || fail "校验清单缺失或重复：$asset"

parent="$HOME/Library/Application Support/DeepChat/$version"
mkdir -p "$parent"
parent="$(cd "$parent" && pwd -P)"
destination="$parent/$target"
[[ ! -L "$destination" ]] || fail "安装位置为符号链接，已停止：$destination"
if [[ "$target" == Codex ]]; then
    cli=/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
    if [[ ! -x "$cli" ]]; then cli="$(command -v codex || true)"; fi
    [[ -x "$cli" ]] || fail '请先安装 ChatGPT 桌面端或 Codex CLI。'
    registered="$("$cli" plugin marketplace list | awk '$1=="dchat-local" {sub(/^[^[:space:]]+[[:space:]]+/, ""); print}')"
    if [[ -n "$registered" ]]; then
        [[ "$registered" == "$destination" ]] || fail "已有其他 dchat-local 市场，未更改：$registered"
        plugins="$("$cli" plugin list)"
        if grep -Eq '^dchat-lite@dchat-local[[:space:]]+installed' <<< "$plugins"; then
            printf 'DeepChat 已安装，未覆盖现有插件。\n'
            exit 0
        fi
    fi
else
    profile="${DSH_HOME:-$HOME/.dsh}/profiles/desktop"
    [[ -f "$profile/package.json" ]] || fail '请先启动一次 DSH 桌面版，再完全退出并重试。'
    if grep -Fq '"dsh-plugin-dchat-lite"' "$profile/package.json"; then
        fail 'DSH 已注册 DeepChat，未覆盖现有插件。'
    fi
fi

# Stage on the same filesystem and extract only the explicitly listed files.
stage="$(mktemp -d "$parent/install.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
archive="$stage/$asset"
if [[ -f "$release/$asset" ]]; then
    cp "$release/$asset" "$archive"
else
    /usr/bin/curl --fail --location --show-error --silent --retry 2 --proto '=https' --proto-redir '=https' \
        --output "$archive" "https://github.com/Brickkkkkk/DeepChat/releases/download/$version/$asset"
fi
actual="$(/usr/bin/shasum -a 256 < "$archive" | awk '{print $1}')"
[[ "$actual" == "$digest" ]] || fail '安装包 SHA-256 不符，安装已停止。'
payload="$stage/payload"
for file in "${files[@]}"; do
    mkdir -p "$payload/$(dirname "$file")"
    /usr/bin/unzip -p "$archive" "$name/$file" > "$payload/$file"
    [[ -s "$payload/$file" ]] || fail "缺少文件：$file"
done
chmod 700 "$payload/Install.command" "$payload/$binary"
if [[ -e "$destination" ]]; then
    [[ -d "$destination" && -z "$(find "$destination" -type l -print -quit)" ]] &&
        diff -qr "$payload" "$destination" >/dev/null || fail "已有不同的文件，未覆盖：$destination"
else
    # An exclusive directory claim also prevents a concurrent install overwriting files.
    mkdir "$destination" || fail "安装位置已被占用：$destination"
    for file in "${files[@]}"; do
        mkdir -p "$destination/$(dirname "$file")"
        mv "$payload/$file" "$destination/$file"
    done
fi
cd "$destination"
./Install.command
printf '已保留插件目录：%s\n' "$destination"
