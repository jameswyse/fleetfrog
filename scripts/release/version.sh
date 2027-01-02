#!/bin/sh
set -eu

PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false pnpm changeset version
major=$(jq --raw-output '.version | split(".")[0]' apps/hub/package.json)
sed -i "s|\(image: ghcr.io/jameswyse/fleetfrog-hub\):.*|\1:$major|" compose.yaml
grep --quiet "image: ghcr.io/jameswyse/fleetfrog-hub:$major\$" compose.yaml
pnpm install --frozen-lockfile

install_browser() {
  pnpm exec playwright install --with-deps --only-shell chromium
}

if ! { { install_browser || install_browser; } && pnpm screenshots; }; then
  git checkout -- docs/images apps/site/src/images apps/site/public/og.png
  git clean --force --quiet -- docs/images apps/site/src/images
  touch "$RUNNER_TEMP/site-pictures-failed"
fi
