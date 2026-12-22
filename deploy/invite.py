#!/usr/bin/env python3
"""Mint one short-lived invitation locally. Never pass the signing key as an argument."""
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time


def check_url(url):
    if not re.fullmatch(r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+run\.app", url) or len(url) > 260:
        raise ValueError("Expected the HTTPS origin of a Cloud Run service (*.run.app)")
    return url


def mint(url, key_hex):
    check_url(url)
    if not re.fullmatch("[0-9a-f]{64}", key_hex) or key_hex == "0" * 64:
        raise ValueError("Expected a nonzero 32-byte invitation key encoded in lowercase hex")
    prefix = f"{int(time.time()) + 600}.{secrets.token_hex(16)}"
    mac = hmac.new(bytes.fromhex(key_hex), prefix.encode(), hashlib.sha256).hexdigest()
    blob = json.dumps({"url": url, "token": f"{prefix}.{mac}"}, separators=(",", ":"))
    return "dchat-invite-v1." + base64.urlsafe_b64encode(blob.encode()).decode().rstrip("=")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    args = parser.parse_args()
    secret = os.environ.get("DCHAT_INVITE_KEY")
    if secret is None:
        if sys.stdin.isatty():
            parser.error("Provide a secret via stdin or DCHAT_INVITE_KEY")
        secret = sys.stdin.read(128).strip()
    try:
        print(mint(args.url.rstrip("/"), secret))
    except ValueError as exc:
        parser.error(str(exc))
