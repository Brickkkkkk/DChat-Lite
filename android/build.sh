#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/sdk.sh"
jar="$(python3 - "$sdk" <<'PY'
import re, sys
from pathlib import Path
jars = {int(p.parent.name[8:]):p for p in (Path(sys.argv[1]) / 'platforms').glob('android-*/android.jar')
        if re.fullmatch(r'android-[0-9]+',p.parent.name) and int(p.parent.name[8:]) >= 35}
if not jars:
    sys.exit('Android SDK Platform 35 or later is required.')
print(jars[min(jars)])
PY
)"
mkdir -p "$output"
tmp="$(mktemp -d "$output/compile.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/generated" "$tmp/assets" "$tmp/classes" "$tmp/dex"
cp -R "$project/res" "$tmp/res"
mkdir -p "$tmp/res/drawable-nodpi"
public="$project/../mobile/public"
# Fixed allowlist: never copy user settings, credentials or logs.
for file in index.html style.css app.js api.js logo.png icon-192.png icon-512.png manifest.webmanifest; do
    cp "$public/$file" "$tmp/assets/"
done
# Build friend chat only into the local Android origin. The remote Agent
# web client does not receive this entry point or the phone identity.
# Only the optional DEEPCHAT_DEFAULT_SERVICE origin is embedded by bundle.js.
node "$project/chat/bundle.js" "$tmp/assets"
cp "$public/logo.png" "$tmp/res/drawable-nodpi/jellyfish.png"
"$tools/aapt2" compile --dir "$tmp/res" -o "$tmp/resources.zip"
"$tools/aapt2" link -o "$tmp/base.apk" -I "$jar" --manifest "$project/AndroidManifest.xml" \
    -A "$tmp/assets" --java "$tmp/generated" "$tmp/resources.zip"
javac --release 8 -encoding UTF-8 -g:none -classpath "$jar" -d "$tmp/classes" "$tmp/generated/io/github/brickkkkkk/deepchat/R.java" "$project/src/"*.java
"$tools/d8" --release --min-api 28 --lib "$jar" --output "$tmp/dex" \
    "$tmp/classes"/io/github/brickkkkkk/deepchat/*.class

# Fixed ZIP order, timestamps and file modes. Keep resources.arsc uncompressed.
python3 - "$tmp" <<'PY'
import sys, zipfile
from pathlib import Path
root = Path(sys.argv[1])
with zipfile.ZipFile(root/'base.apk') as src, zipfile.ZipFile(root/'packed.apk','w') as out:
    files = {n: src.read(n) for n in src.namelist() if not n.endswith('/')}
    files['classes.dex'] = (root/'dex'/'classes.dex').read_bytes()
    for name, data in sorted(files.items()):
        info = zipfile.ZipInfo(name, (2000, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        out.writestr(info, data)
PY
"$tools/zipalign" -f 4 "$tmp/packed.apk" "$tmp/aligned.apk"
"$tools/zipalign" -c 4 "$tmp/aligned.apk"
"$tools/aapt2" dump badging "$tmp/aligned.apk" | grep -E '^(package:|sdkVersion:|targetSdkVersion:|launchable-activity:)'
mv -f "$tmp/aligned.apk" "$unsigned"
echo "Unsigned APK: $unsigned"
