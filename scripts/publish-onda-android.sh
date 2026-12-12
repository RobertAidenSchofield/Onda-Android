#!/usr/bin/env bash
#
# Publishes signed Onda-Android per-ABI APKs + update.json to the rolling
# `android` release on RobertAidenSchofield/Onda-Android so in-app Updater.kt
# can check, download, verify SHA-256, and install updates automatically.
#
# Usage:
#   scripts/publish-onda-android.sh [version] [versionCode]
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-1.0.0-onda}"
VERSION_CODE="${2:-24}"
REPO="RobertAidenSchofield/Onda-Android"
TAG="android"
APK_DIR="$ROOT/packages/android/app/build/outputs/apk/release"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

for abi in arm64-v8a armeabi-v7a x86_64; do
  src="$APK_DIR/app-$abi-release.apk"
  [ -f "$src" ] || { echo "Missing $src — build :app:assembleRelease first." >&2; exit 1; }
  cp "$src" "$STAGE/Onda-$abi.apk"
done

SHA_ARM64="$(shasum -a 256 "$STAGE/Onda-arm64-v8a.apk" | awk '{print $1}')"
SHA_ARM32="$(shasum -a 256 "$STAGE/Onda-armeabi-v7a.apk" | awk '{print $1}')"
SHA_X86_64="$(shasum -a 256 "$STAGE/Onda-x86_64.apk" | awk '{print $1}')"

cat > "$STAGE/update.json" <<EOF
{
  "version": "$VERSION",
  "versionCode": $VERSION_CODE,
  "apks": {
    "arm64-v8a": {
      "name": "Onda-arm64-v8a.apk",
      "sha256": "$SHA_ARM64"
    },
    "armeabi-v7a": {
      "name": "Onda-armeabi-v7a.apk",
      "sha256": "$SHA_ARM32"
    },
    "x86_64": {
      "name": "Onda-x86_64.apk",
      "sha256": "$SHA_X86_64"
    }
  }
}
EOF

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" \
    "$STAGE/Onda-arm64-v8a.apk" \
    "$STAGE/Onda-armeabi-v7a.apk" \
    "$STAGE/Onda-x86_64.apk" \
    "$STAGE/update.json" \
    --repo "$REPO" --clobber
  gh release edit "$TAG" --repo "$REPO" --title "Onda for Android $VERSION"
else
  gh release create "$TAG" \
    "$STAGE/Onda-arm64-v8a.apk" \
    "$STAGE/Onda-armeabi-v7a.apk" \
    "$STAGE/Onda-x86_64.apk" \
    "$STAGE/update.json" \
    --repo "$REPO" \
    --title "Onda for Android $VERSION" \
    --notes "Onda for Android $VERSION (versionCode $VERSION_CODE). In-app updates via update.json."
fi

echo "Published $VERSION (code $VERSION_CODE) to https://github.com/$REPO/releases/tag/$TAG"
echo "Update feed: https://github.com/$REPO/releases/download/$TAG/update.json"
