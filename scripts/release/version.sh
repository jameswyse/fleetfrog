#!/bin/sh
set -eu

PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false pnpm changeset version
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps --only-shell chromium
pnpm screenshots
