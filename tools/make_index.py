"""Generate the DSH format 1 market index for a pinned DChat Lite release."""

import argparse
import json
from pathlib import Path
import re
import time


REPOSITORY = "https://github.com/Brickkkkkk/DChat-Lite"
OUTPUT = Path(__file__).resolve().parents[1] / "index.json"


def make_index(commit: str, timestamp: int) -> dict:
    plugin = {
        "name": "dsh-plugin-dchat-lite",
        "title": "DChat Lite · 双人私聊",
        "description": {
            "zh": "在 DSH 侧边栏与使用 DSH、Codex 或 WorkBuddy 的好友文字私聊。默认 P2P，可自建离线信箱。支持 macOS arm64 和 Windows x64。",
            "en": "Chat one-to-one in the DSH sidebar with a friend using DSH, Codex or WorkBuddy. P2P by default with an optional private mailbox. Supports macOS arm64 and Windows x64.",
        },
        "author": "Brickkkkkk",
        "homepage": REPOSITORY,
        "repository": {"url": REPOSITORY},
        "metadata": {
            "keywords": [
                "DChat Lite", "dchat-lite", "双人私聊", "私聊", "聊天", "chat",
                "DSH", "P2P", "离线信箱", "DeepSeek Harness", "Codex", "WorkBuddy",
            ]
        },
        "versions": [
            {
                "version": "0.2.0",
                "publishTimestamp": timestamp,
                "source": {"type": "git", "url": REPOSITORY, "commit": commit},
            }
        ],
    }
    return {"format": 1, "title": "DChat Lite", "plugins": [plugin]}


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
