#!/usr/bin/env bash
set -euo pipefail
umask 077
source "$(dirname "$0")/sdk.sh"
[[ -s "$unsigned" ]] || { echo 'Run bash android/build.sh first.' >&2; exit 1; }
tmp="$(mktemp -d "$output/sign.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
if [[ $# == 1 && "$1" == --debug ]]; then
    signed="$base-debug.apk"
    KEYSTORE_PATH="$tmp/throwaway.p12"
    KEY_ALIAS=deepchat-test
    KEYSTORE_PASSWORD="$(python3 -c 'import secrets;print(secrets.token_hex(24))')"
    export KEYSTORE_PASSWORD KEY_PASSWORD="$KEYSTORE_PASSWORD"
    keytool -genkeypair -alias "$KEY_ALIAS" -keyalg RSA -keysize 3072 -validity 365 \
        -dname "CN=DeepChat Local Test" -storetype PKCS12 -keystore "$KEYSTORE_PATH" \
        -storepass:env KEYSTORE_PASSWORD -noprompt
    echo 'Temporary signing key. Future builds cannot update this installation.' >&2
elif [[ $# == 0 ]]; then
    signed="$base.apk"
    : "${KEYSTORE_PATH:?Missing keystore file}" "${KEY_ALIAS:?Missing alias}" "${KEYSTORE_PASSWORD:?Missing store password}"
    export KEYSTORE_PASSWORD KEY_PASSWORD="${KEY_PASSWORD:-$KEYSTORE_PASSWORD}"
else
    echo "Usage: bash android/sign.sh [--debug]" >&2
    exit 1
fi
"$tools/apksigner" sign --ks "$KEYSTORE_PATH" --ks-key-alias "$KEY_ALIAS" \
    --ks-pass env:KEYSTORE_PASSWORD --key-pass env:KEY_PASSWORD \
    --v4-signing-enabled false --out "$tmp/signed.apk" "$unsigned"
"$tools/apksigner" verify --verbose --print-certs "$tmp/signed.apk"
"$tools/zipalign" -c 4 "$tmp/signed.apk"
mv -f "$tmp/signed.apk" "$signed"
echo "Signed APK: $signed"
