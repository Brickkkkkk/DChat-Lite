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
        "title": "DeepChat · 好友私聊",
        "description": {
            "zh": "在 DSH 侧边栏与使用 DSH、Codex 或 WorkBuddy 的好友文字私聊。默认 P2P，自建信箱支持私人邮箱登录、多设备同步好友。支持本机加密待发及已配对手机的 DSH 余额查询。支持 macOS arm64 和 Windows x64。",
            "en": "Chat one-to-one in the DSH sidebar with a friend using DSH, Codex or WorkBuddy. P2P with an encrypted local queue. Add friends and sign in on multiple devices with private email profiles on a self-hosted mailbox. Supports macOS arm64 and Windows x64.",
        },
        "author": "Brickkkkkk",
        "homepage": REPOSITORY,
        "repository": {"url": REPOSITORY},
        "metadata": {
            "keywords": [
                "DeepChat", "DChat Lite", "dchat-lite", "离线发送", "双人私聊", "好友", "邀请注册", "friends", "私聊", "聊天", "chat",
                "DSH", "Antigravity", "余额", "P2P", "离线信箱", "DeepSeek Harness", "Codex", "WorkBuddy",
            ]
        },
        "versions": [
            {
                "version": "0.6.1",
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
