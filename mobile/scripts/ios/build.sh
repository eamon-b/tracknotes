#!/usr/bin/env bash
# Compiles the Release app from scratch on a Mac, without an Apple account: expo
# prebuild, CocoaPods, xcodebuild. Run by .github/workflows/ios-simulator.yml,
# from mobile/ after `npm ci`. Overwrites mobile/ios.
#
#   scripts/ios/build.sh simulator|device <output dir>
set -euo pipefail

TARGET=$1 OUT=$2
cd "$(dirname "$0")/../.."
mkdir -p "$OUT"
DERIVED=$(mktemp -d)

# The public URLs a real build has baked in
while IFS= read -r pair; do export "${pair?}"; done < <(
  jq -r '.build.base.env | to_entries[] | "\(.key)=\(.value)"' eas.json)

npx expo prebuild --platform ios --no-install
(cd ios && pod install)

args=(-workspace ios/Tracknotes.xcworkspace -scheme Tracknotes -configuration Release
  -derivedDataPath "$DERIVED" ONLY_ACTIVE_ARCH=YES ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO)
if [ "$TARGET" = device ]; then
  args+=(-sdk iphoneos -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO)
else
  # Signed "to run locally", which needs no account: unsigned, the Keychain refuses the app
  args+=(-sdk iphonesimulator -destination 'generic/platform=iOS Simulator')
fi
xcodebuild -version | tee "$OUT/xcode.txt"
xcodebuild "${args[@]}" build 2>&1 | tee "$OUT/xcodebuild.log" |
  xcbeautify --quieter --renderer github-actions

app=$(ls -d "$DERIVED"/Build/Products/Release-*/Tracknotes.app)
test -s "$app/main.jsbundle"
plutil -convert xml1 -o "$OUT/Info.plist" "$app/Info.plist"
cp "$app/PrivacyInfo.xcprivacy" "$OUT/"
du -sh "$app" | cut -f1 > "$OUT/size.txt"
tar -C "$(dirname "$app")" -czf "$OUT/Tracknotes.app.tar.gz" Tracknotes.app
