#!/bin/sh
set -eu

# The key releases are signed with, which docs/development/releasing.md describes. The agent carries it too.
release_key="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEsrE7jwC7DdJ4pIDehO+UYjB5F4GRznUVT8S4iHmse"

fail() {
  echo "fleetfrog: $1" >&2
  exit 1
}

# Downloads over HTTPS only, and refuses a redirect to anything else.
fetch() {
  curl -fsSL --proto '=https' --proto-redir '=https' -o "$1" "$2"
}

main() {
  pairing_string="${1:-}"
  version="${FLEETFROG_VERSION:-latest}"
  install_dir="${FLEETFROG_INSTALL_DIR:-$HOME/.local/bin}"

  if [ -d "$install_dir/fleetfrog" ]; then
    fail "$install_dir/fleetfrog is a directory. Choose another install location with FLEETFROG_INSTALL_DIR."
  fi

  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=macos ;;
    *) fail "there is no agent build for $(uname -s)" ;;
  esac

  case "$(uname -m)" in
    x86_64 | amd64) arch=x86_64 ;;
    aarch64 | arm64) arch=aarch64 ;;
    *) fail "there is no agent build for $(uname -m)" ;;
  esac

  asset="fleetfrog-$os-$arch"

  case "$asset" in
    fleetfrog-macos-x86_64) fail "there is no agent build for Intel Macs" ;;
  esac

  case "${version#v}" in
    0.*) fail "choose a FleetFrog release from 1.0.0 onwards" ;;
  esac

  if [ "$version" = latest ]; then
    downloads="https://github.com/jameswyse/fleetfrog/releases/latest/download"
  else
    downloads="https://github.com/jameswyse/fleetfrog/releases/download/v${version#v}"
  fi

  command -v ssh-keygen >/dev/null 2>&1 ||
    fail "needs ssh-keygen, from OpenSSH, to check the release's signature"

  if [ "$os" = linux ] && [ -n "$pairing_string" ]; then
    systemctl --user show >/dev/null 2>&1 ||
      fail "the agent needs a systemd user session on Linux. Sign in directly as the user who owns the repos and try again."
  fi

  mkdir -p "$install_dir"
  # Downloaded beside the installed binary, so moving it into place is a rename. A running agent
  # keeps its old copy, and macOS runs the new one instead of refusing a binary changed in place.
  # A fresh name each time, so nothing left there beforehand, such as a link, is written through.
  download=$(mktemp "$install_dir/.fleetfrog.download.XXXXXX")
  checksums=$(mktemp)
  signature=$(mktemp)
  allowed_signers=$(mktemp)
  trap 'rm -f "$download" "$checksums" "$signature" "$allowed_signers"' EXIT

  fetch "$checksums" "$downloads/SHA256SUMS"

  fetch "$signature" "$downloads/SHA256SUMS.sig" ||
    fail "couldn't download the release's signature, so its checksums can't be trusted"
  echo "releases@fleetfrog.dev $release_key" >"$allowed_signers"

  if ! ssh-keygen -Y verify -f "$allowed_signers" -I releases@fleetfrog.dev \
    -n fleetfrog-release -s "$signature" <"$checksums" >/dev/null; then
    fail "the release's signature didn't check out, so its checksums can't be trusted"
  fi

  fetch "$download" "$downloads/$asset"

  expected=$(awk -v name="$asset" '$2 == name { print $1 }' "$checksums")

  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$download" | cut -d " " -f 1)
  else
    actual=$(shasum -a 256 "$download" | cut -d " " -f 1)
  fi

  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    fail "the download doesn't match the release's checksum"
  fi

  chmod 755 "$download"
  if [ -n "$pairing_string" ]; then
    installed=$("$download" --version --pair)
  else
    installed=$("$download" --version)
  fi
  case "$installed" in
    [1-9]*.*.*) ;;
    *) fail "expected a FleetFrog release from 1.0.0 onwards" ;;
  esac
  if [ "$version" != latest ] && [ "$installed" != "${version#v}" ]; then
    fail "the downloaded agent doesn't match the requested release"
  fi
  if [ -n "$pairing_string" ]; then
    "$download" pair "$pairing_string" >/dev/null
    "$download" --version >/dev/null ||
      fail "the pairing was saved but the new agent wasn't installed. Restart the previous agent to use the new pairing, or get a new code and try again."
  fi
  mv -f "$download" "$install_dir/fleetfrog"
  echo "Installed the FleetFrog agent $installed at $install_dir/fleetfrog."

  if [ -n "$pairing_string" ]; then
    echo "Paired this machine with the hub."
    "$install_dir/fleetfrog" service install
  else
    echo "To pair this machine, open Fleet › Add machine. To update an existing agent, restart its service."
  fi

  case ":$PATH:" in
    *":$install_dir:"*) ;;
    *) printf "To run fleetfrog by name, add this line to your shell's profile:\n  export PATH=\"%s:\$PATH\"\n" "$install_dir" ;;
  esac
}

# Everything runs from one function, so a download cut short can't run half the script.
main "$@"
