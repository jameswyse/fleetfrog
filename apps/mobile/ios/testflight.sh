set -euo pipefail

cd "$(dirname "$0")"
mode=${1:-archive}
build=$(date -u +%s)
output="$PWD/DerivedData/TestFlight/$build"
archive="$output/FleetFrog.xcarchive"

case "$mode" in
  archive)
    signing=(CODE_SIGNING_ALLOWED=NO)
    ;;
  upload)
    : "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID}"
    : "${APP_STORE_CONNECT_KEY_PATH:?Set APP_STORE_CONNECT_KEY_PATH to an absolute path}"
    : "${APP_STORE_CONNECT_KEY_ID:?Set APP_STORE_CONNECT_KEY_ID}"
    : "${APP_STORE_CONNECT_ISSUER_ID:?Set APP_STORE_CONNECT_ISSUER_ID}"

    key="$APP_STORE_CONNECT_KEY_PATH"
    root=$(git rev-parse --show-toplevel)
    if [[ "$key" != /* || ! -f "$key" || ! -r "$key" ]]; then
      echo "Use the absolute path to a readable App Store Connect key outside the repository." >&2
      exit 1
    fi
    key=$(realpath "$key")
    if [[ "$key" == "$root"/* ]]; then
      echo "Keep the App Store Connect key outside the repository." >&2
      exit 1
    fi
    auth=(-allowProvisioningUpdates -authenticationKeyPath "$key"
          -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID")
    signing=("DEVELOPMENT_TEAM=$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic "${auth[@]}")
    ;;
  *)
    echo "Choose archive or upload." >&2
    exit 1
    ;;
esac

xcodebuild archive -project FleetFrog.xcodeproj -scheme FleetFrog -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$PWD/DerivedData" \
  -archivePath "$archive" "CURRENT_PROJECT_VERSION=$build" "${signing[@]}"

if [[ "$mode" == upload ]]; then
  xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist ExportOptions.plist \
    -exportPath "$output/export" "${auth[@]}"
else
  echo "$archive"
fi
