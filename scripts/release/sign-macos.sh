#!/bin/bash
set -euo pipefail

files=$1
unsigned=$2
signed=$3
agent=fleetfrog-macos-aarch64
scripts=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
keychain="$HOME/Library/Keychains/fleetfrog-release-$$.keychain-db"
keychains=()
while IFS= read -r path; do
  keychains+=("$path")
done < <(security list-keychains -d user | sed 's/^ *"//; s/"$//')

clean_up() {
  security list-keychains -d user -s "${keychains[@]}"
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap clean_up EXIT

hide_signer() {
  sed -E "s/Developer ID Application:.*/Developer ID Application: [hidden]/; s/$team/[team]/g;
    s/$APPLE_NOTARY_KEY_ID/[key]/g; s/$APPLE_NOTARY_ISSUER_ID/[issuer]/g"
}

run() {
  if ! "$@" >"$work/output" 2>&1; then
    hide_signer <"$work/output" >&2
    echo "::error::Failed: $1 $2" >&2
    exit 1
  fi
}

mkdir "$work/build"
tar -xf "$unsigned" -C "$work/build"

(
  umask 077
  printf '%s\n' "$APPLE_SIGNING_KEY" >"$work/signing.key"
  printf '%s\n' "$APPLE_SIGNING_CERTIFICATE" >"$work/signing.pem"
  printf '%s\n' "$APPLE_NOTARY_KEY" >"$work/notary.p8"
)

team=$(openssl x509 -in "$work/signing.pem" -noout -subject -nameopt multiline |
  sed -n 's/^ *organizationalUnitName *= *//p')
if ! [[ $team =~ ^[A-Z0-9]{10}$ ]]; then
  echo "::error::APPLE_SIGNING_CERTIFICATE names no team." >&2
  exit 1
fi
identity=$(openssl x509 -in "$work/signing.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
password=$(uuidgen)

run security create-keychain -p "$password" "$keychain"
run security set-keychain-settings "$keychain"
run security unlock-keychain -p "$password" "$keychain"
run security import "$work/signing.key" -k "$keychain" -T /usr/bin/codesign
run security import "$work/signing.pem" -k "$keychain"
run security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain"
run security list-keychains -d user -s "${keychains[@]}" "$keychain"

sign() {
  local file=$1 identifier=$2

  run codesign --force --sign "$identity" --keychain "$keychain" --identifier "$identifier" \
    --options runtime --timestamp "$file"
  run codesign --verify --strict \
    -R="identifier \"$identifier\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"$team\"" \
    "$file"
}

notary=(--key "$work/notary.p8" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID")

notarise() {
  local status submission

  xcrun notarytool submit "$1" "${notary[@]}" --wait --timeout 30m \
    --output-format json >"$work/notary.json" 2>"$work/output" || true
  status=$(jq -r .status "$work/notary.json" 2>/dev/null || true)

  if [ "$status" != Accepted ]; then
    hide_signer <"$work/output" >&2
    submission=$(jq -r '.id // empty' "$work/notary.json" 2>/dev/null || true)
    if [ -n "$submission" ]; then
      xcrun notarytool log "$submission" "${notary[@]}" 2>/dev/null | jq .issues | hide_signer >&2 || true
    fi
    echo "::error::Apple didn't notarise $(basename "$1"). Its answer was \"${status:-nothing}\"." >&2
    exit 1
  fi
}

staple_app() {
  run xcrun stapler staple "$1"
  run spctl --assess --type execute "$1"
}

sign_agent() {
  local app="$work/build/FleetFrog.app"

  sign "$work/build/$agent" fleetfrog
  sign "$app" net.fleetfrog.menu-bar
  run ditto -c -k "$work/build" "$work/submission.zip"
  notarise "$work/submission.zip"
  staple_app "$app"

  mv "$work/build/$agent" "$signed/"
  run ditto -c -k --keepParent "$app" "$signed/$agent-app.zip"
}

sign_app() {
  local app="$work/build/FleetFrog.app" image="$work/FleetFrog.dmg"

  sign "$app" net.fleetfrog.app
  run ditto -c -k --keepParent "$app" "$work/submission.zip"
  notarise "$work/submission.zip"
  staple_app "$app"

  run "$scripts/make-disk-image.sh" "$app" "$image"
  sign "$image" net.fleetfrog.disk-image
  notarise "$image"
  run xcrun stapler staple "$image"
  run spctl --assess --type open --context context:primary-signature "$image"

  run ditto -c -k --keepParent "$app" "$signed/FleetFrog.zip"
  mv "$image" "$signed/"
}

mkdir -p "$signed"

case $files in
  agent) sign_agent ;;
  app) sign_app ;;
  *)
    echo "::error::Choose which files to sign: agent or app." >&2
    exit 1
    ;;
esac

echo "Signed and notarised:"
ls "$signed"
