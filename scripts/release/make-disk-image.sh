#!/bin/bash
set -euo pipefail

app=$1
image=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

ditto "$app" "$work/FleetFrog.app"
ln -s /Applications "$work/Applications"
hdiutil create -volname FleetFrog -srcfolder "$work" -fs HFS+ -format UDZO "$image"
