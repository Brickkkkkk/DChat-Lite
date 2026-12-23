"""Generate the DSH format 1 market index for a pinned DeepChat release."""

import argparse
import json
from pathlib import Path
import re
import time


REPOSITORY = "https://github.com/Brickkkkkk/DeepChat"
OUTPUT = Path(__file__).resolve().parents[1] / "index.json"


def make_index(commit: str, timestamp: int) -> dict:
    plugin = {
        "name": "dsh-plugin-dchat-lite",
        "title": "DeepChat · 消息与好友",
        "description": {
            "zh": "在 DSH 侧边栏用邮箱验证码登录，首次登录自动注册。实时接收好友私信和群聊消息，查看未读数。支持安卓后台提醒。支持 DSH、Codex、WorkBuddy 和安卓。支持免注册直接配对、本机加密待发和已配对手机的 DSH 余额查询。适用于 macOS arm64 和 Windows x64。",
            "en": "Sign in by email code in the DSH sidebar. First-time users are registered automatically. Receive direct and group messages in real time, with optional Android background alerts. Works with DSH, Codex, WorkBuddy and Android. Direct pairing and an encrypted outbox are also available. Supports macOS arm64 and Windows x64.",
        },
        "author": "Brickkkkkk",
        "homepage": REPOSITORY,
        "repository": {"url": REPOSITORY},
        "metadata": {
            "keywords": [
                "DeepChat", "DChat Lite", "dchat-lite", "离线发送", "邮箱登录", "好友", "邮箱注册", "friends", "私聊", "群聊", "未读", "实时消息", "聊天", "chat",
                "DSH", "Antigravity", "余额", "P2P", "离线信箱", "DeepSeek Harness", "Codex", "WorkBuddy",
            ]
        },
        "versions": [
            {
                "version": "0.9.0",
                "publishTimestamp": timestamp,
                "source": {"type": "git", "url": REPOSITORY, "commit": commit},
            }
        ],
    }
    return {"format": 1, "title": "DeepChat", "plugins": [plugin]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commit", help="full 40-digit hexadecimal Git commit SHA")
    parser.add_argument("timestamp", nargs="?", type=int, default=int(time.time()),
                        help="publication time in Unix seconds (default: now)")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-fA-F]{40}", args.commit):
        parser.error("commit must be a full 40-digit hexadecimal Git SHA")
    if not 0 <= args.timestamp < 10**11:
        parser.error("timestamp must be Unix seconds in [0, 10^11)")

    index = make_index(args.commit.lower(), args.timestamp)
    OUTPUT.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
