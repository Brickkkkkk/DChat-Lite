#!/usr/bin/env bash
# Shared by build.sh and sign.sh. No tools or SDK licenses are installed here.
project="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
output="$project/build"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
[[ -d "$sdk" ]] || { echo "Set ANDROID_HOME to an installed Android SDK." >&2; exit 1; }
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
tools="$(python3 - "$sdk" <<'PY'
import re, sys
from pathlib import Path
dirs = [p for p in (Path(sys.argv[1]) / 'build-tools').glob('*')
        if re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+',p.name) and int(p.name.split('.')[0]) >= 35]
if not dirs:
    sys.exit('Android SDK Build Tools 35.0.0 or later are required.')
print(max(dirs, key=lambda p: tuple(map(int,p.name.split('.')))))
PY
)"
version="$(python3 - "$project/AndroidManifest.xml" <<'PY'
import sys, xml.etree.ElementTree as ET
print(ET.parse(sys.argv[1]).getroot().attrib['{http://schemas.android.com/apk/res/android}versionName'])
PY
)"
base="$output/DeepChat-$version"
unsigned="$base-unsigned.apk"
