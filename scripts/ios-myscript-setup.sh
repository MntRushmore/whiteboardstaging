#!/bin/bash
# The iPad's on-device reader's secrets (docs/ONDEVICE-READER.md): MyScript's licence certificate and
# its math2 recognition assets, into ios/Support/Secrets/ (gitignored: THE REPO IS PUBLIC, neither
# may ever be committed). The app's "MyScript secrets" build phase copies them into Agathon.app when
# they are there; without them the app builds and runs as before (no on-device reader).
#
#   scripts/ios-myscript-setup.sh            the certificate from ~/.config, the assets downloaded once
#   scripts/ios-myscript-setup.sh --check    say what is there, change nothing (exit 1 if incomplete)
#
# The certificate: MyScript's developer portal mails MyCertificate.c (for bundle id app.agathon.ios).
# Keep it at ~/.config/agathon-classroom/myscript/MyCertificate.c (chmod 600), or point MYSCRIPT_CERT
# at it. This script turns its C byte array into ios/Support/Secrets/myscript.cert (the raw bytes the
# SDK's IINKEngine(certificate:) takes).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SECRETS="$ROOT/ios/Support/Secrets"
CERT_SRC=${MYSCRIPT_CERT:-$HOME/.config/agathon-classroom/myscript/MyCertificate.c}
ASSETS_URL=${MYSCRIPT_ASSETS_URL:-https://download.myscript.com/iink/recognitionAssets_iink_4.5/myscript-iink-recognition-math2.zip}
CACHE=${MYSCRIPT_CACHE:-$HOME/.config/agathon-classroom/myscript}
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

# never inside a tracked path: the folder must be ignored by git
if ! git -C "$ROOT" check-ignore -q "$SECRETS/myscript.cert"; then
  echo "ios-myscript-setup: $SECRETS is not gitignored — refusing (the repo is public)" >&2
  exit 1
fi

have_cert=0; have_assets=0
[ -s "$SECRETS/myscript.cert" ] && have_cert=1
[ -s "$SECRETS/recognition-assets/resources/math/math-sr.res" ] && [ -f "$SECRETS/recognition-assets/conf/math2.conf" ] && have_assets=1
if [ $CHECK = 1 ]; then
  echo "certificate: $([ $have_cert = 1 ] && echo yes || echo "no ($CERT_SRC)")"
  echo "math2 assets: $([ $have_assets = 1 ] && echo yes || echo no)"
  [ $have_cert = 1 ] && [ $have_assets = 1 ]
  exit $?
fi

mkdir -p "$SECRETS"
chmod 700 "$SECRETS"

# 1. the certificate: MyCertificate.c's byte array → raw bytes
if [ -f "$CERT_SRC" ]; then
  python3 -I - "$CERT_SRC" "$SECRETS/myscript.cert" <<'PY'
import re, sys
src, out = sys.argv[1], sys.argv[2]
text = open(src, encoding="utf-8", errors="replace").read()
# drop comments, then take the first brace-enclosed initializer that holds numbers
text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
text = re.sub(r"//[^\n]*", " ", text)
data = None
for m in re.finditer(r"\{([^{}]*)\}", text):
    body = m.group(1)
    nums = re.findall(r"-?0[xX][0-9a-fA-F]+|-?\d+", body)
    if len(nums) > 16 and len(nums) >= len([t for t in body.split(",") if t.strip()]) - 1:
        data = bytes((int(n, 0) % 256) for n in nums)
        break
if data is None:
    sys.exit("ios-myscript-setup: no byte array found in the certificate file")
with open(out, "wb") as f:
    f.write(data)
print(f"certificate: {len(data)} bytes")
PY
  chmod 600 "$SECRETS/myscript.cert"
elif [ $have_cert = 0 ]; then
  echo "ios-myscript-setup: no certificate at $CERT_SRC (the app builds without the reader)" >&2
fi

# 2. the math2 assets (about 14 MB; downloaded once, kept beside the certificate)
if [ $have_assets = 0 ]; then
  mkdir -p "$CACHE"
  ZIP="$CACHE/myscript-iink-recognition-math2.zip"
  [ -s "$ZIP" ] || curl -sSfL "$ASSETS_URL" -o "$ZIP"
  TMP=$(mktemp -d)
  unzip -q -o "$ZIP" -d "$TMP"
  rm -rf "$SECRETS/recognition-assets"
  mkdir -p "$SECRETS/recognition-assets"
  cp -R "$TMP/recognition-assets/conf" "$TMP/recognition-assets/resources" "$SECRETS/recognition-assets/"
  rm -rf "$TMP"
  echo "math2 assets: $(du -sh "$SECRETS/recognition-assets" | cut -f1)"
fi
echo "ios-myscript-setup: $SECRETS ready (certificate $([ -s "$SECRETS/myscript.cert" ] && echo yes || echo no), assets yes)"
