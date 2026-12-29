# Release a version

Every package shares one version, which [changesets](https://github.com/changesets/changesets) bumps.

Agents update to their hub's version and never past it, so every release ships the hub image and the agent binaries together, even when only one of them changed. `fleetfrog update` and the dashboard's update buttons download the agent from the GitHub release named after the hub's version.

To show what changed, `fleetfrog update` reads `apps/agent/CHANGELOG.md` at the hub's version tag from GitHub and lists up to 12 changes since the installed version, newest versions first. The dashboard links to the same file. Updates still work if the changelog moves or changes format, but `fleetfrog update` can no longer list the changes, and a move also breaks the dashboard's link.

## Versions

Describe each change people will notice in a changeset, naming the packages it changes:

```sh
pnpm changeset --patch @fleetfrog/web -m 'Centre rows in the repository grid.'
```

Use `major` for breaking changes, `minor` for new features and `patch` for fixes. Changesets raises every package to the highest bump among the pending changesets.

## Releasing a version

The [release workflow](../../.github/workflows/release.yml) runs on every push to `main`. While changesets are pending, it keeps a pull request named "chore(release): version packages" up to date. That pull request runs [`scripts/release/version.sh`](../../scripts/release/version.sh). The script runs `pnpm changeset version`, which bumps every package and writes the changes into each package's `CHANGELOG.md`. [`@changesets/changelog-github`](https://github.com/changesets/changesets/tree/main/packages/changelog-github) ends each entry with a link to the pull request that added its changeset, or to the commit when it was pushed straight to `main`. It looks them up with the release app's token, so `pnpm changeset version` fails locally without a `GITHUB_TOKEN` in the environment or in a `.env` file. The script then runs `pnpm screenshots`, so the screenshots in the README and on the website, and the website's social preview image, show the interface being released.

Merging it releases the version. The workflow then:

1. Builds the agent for Linux on x86-64 and ARM, linked statically against musl so it runs on any distribution, and for macOS on Apple silicon. It sets `FLEETFROG_RELEASE`, which marks the build as one that can update itself.
2. [Signs and notarises](#signing-the-mac-agent) the Mac agent and `FleetFrog.app`.
3. Builds the hub image for `linux/amd64` and `linux/arm64`.
4. Once every build passes and the Mac files are signed, publishes the hub image at its full version, such as `ghcr.io/jameswyse/fleetfrog-hub:1.0.0`, and attests its digest.
5. Signs `SHA256SUMS` with the release signing key, then creates the GitHub release and its version tag, such as `v1.0.0`, with the three FleetFrog binaries, `FleetFrog.app` in `fleetfrog-macos-aarch64-app.zip`, `install.sh`, `SHA256SUMS` and its signature, `SHA256SUMS.sig`. Its notes merge the version's sections from every changelog.
6. Tags the same image digest with the major version, such as `1`, the minor version, such as `1.0`, and `latest`.
7. Points the `website` branch at the release's commit, using the [release app](#setting-up-the-release-app). Workers Builds deploys [fleetfrog.dev](https://fleetfrog.dev) from that branch, so the website changes only when a version is released.

The workflow marks the GitHub release as Latest. The [website](../../apps/site/README.md) links to its binaries. [`compose.yaml`](../../compose.yaml) uses the major version's tag, and the dashboard pins the installer and agent to the hub version.

If image tagging or the website update fails after the GitHub release exists, rerun the failed promotion job before publishing another release.

If a build fails, push a fix to `main` without a changeset. That push releases the same version, since it has no GitHub release yet. Rerunning the failed jobs also works when the failure was temporary, such as Apple's notary service being down.

## Checking a release

The workflow attests where each binary and the image came from. Check them with the GitHub CLI:

```sh
gh attestation verify fleetfrog-linux-x86_64 --repo jameswyse/fleetfrog
gh attestation verify oci://ghcr.io/jameswyse/fleetfrog-hub:1.0.0 --repo jameswyse/fleetfrog
```

## The signing key

Each release signs its `SHA256SUMS` with an OpenSSH ed25519 key, in the namespace `fleetfrog-release`. The install command trusts the installer it downloads from GitHub. The installer and the agent verify the signature before using the checksums to check a downloaded binary.

The private key is the secret `RELEASE_SIGNING_KEY`, which holds the contents of the private key file. It belongs to the `release` environment, which only runs on `main` can use, so a pull request can't read it. The public key is:

```
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEsrE7jwC7DdJ4pIDehO+UYjB5F4GRznUVT8S4iHmse
```

It's embedded in [`install.sh`](../../scripts/release/install.sh) as `release_key` and in the agent as `RELEASE_KEY` in [`apps/agent/src/update/signature.rs`](../../apps/agent/src/update/signature.rs). The workflow checks each new signature against the copy in `install.sh`, so a wrong secret stops the GitHub release and leaves the moving image tags unchanged.

Keep a backup of the private key. If it's lost, agents already installed can't check a release signed with a new key, so they can't update themselves until they're installed again with the install script that carries the new key.

To check a release by hand, download `SHA256SUMS` and `SHA256SUMS.sig` from it, then run:

```sh
echo 'releases@fleetfrog.dev ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEsrE7jwC7DdJ4pIDehO+UYjB5F4GRznUVT8S4iHmse' > allowed_signers
ssh-keygen -Y verify -f allowed_signers -I releases@fleetfrog.dev -n fleetfrog-release -s SHA256SUMS.sig < SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
```

## Signing the Mac agent

The `sign-macos` job signs the Mac agent and `FleetFrog.app` with an Apple Developer ID certificate and has Apple notarise them, using [`scripts/release/sign-macos.sh`](../../scripts/release/sign-macos.sh). If it fails, nothing is published. The job runs none of FleetFrog's own code, so the build and its dependencies never share a machine with the key.

macOS remembers what someone allowed by the signing identifier and the team. Never change the agent's identifier, `fleetfrog`, or the app's, `net.fleetfrog.menu-bar`. A test showed that a new identifier loses access to the local network.

To rehearse signing without publishing, run the workflow by hand on `main` while changesets are pending or when the current version is already released. It builds and signs the agents and keeps them as workflow artifacts. Otherwise a manual run publishes the release.

The `release` environment holds these secrets:

| Secret                      | Contents                                         |
| --------------------------- | ------------------------------------------------ |
| `APPLE_SIGNING_KEY`         | The certificate's private key, as PEM            |
| `APPLE_SIGNING_CERTIFICATE` | The Developer ID Application certificate, as PEM |
| `APPLE_NOTARY_KEY`          | The App Store Connect API key's `.p8` file       |
| `APPLE_NOTARY_KEY_ID`       | That key's ID                                    |
| `APPLE_NOTARY_ISSUER_ID`    | The API's issuer ID                              |

The certificate expires on 28/01/2028. Versions already released keep working after that, because Apple timestamps each signature, but new releases fail until you replace the key and certificate. Use a certificate from the same team, so Macs keep their permissions. Revoke a certificate only if its key leaks, because macOS can then refuse to run every version signed with it.

## Setting up the release app

A pull request opened with the workflow's own token doesn't start other workflows, so the Version packages pull request would get no CI. The workflow opens it as a GitHub App instead. The app also moves the `website` branch, which the repository's `website` ruleset lets only the app and repository admins update. To set one up:

1. [Create a GitHub App](https://github.com/settings/apps/new) owned by your account. Give it any name and homepage URL, clear **Webhook › Active**, and grant these repository permissions: **Contents** read and write, **Pull requests** read and write. Allow it to be installed only on this account.
2. On the app's page, note its **Client ID** and generate a private key.
3. Install the app on the `fleetfrog` repository only.
4. In the repository's **Settings › Secrets and variables › Actions**, add the variable `RELEASE_APP_CLIENT_ID` with the client ID, and the secret `RELEASE_APP_PRIVATE_KEY` with the contents of the private key file.
5. In the repository's **Settings › Rules › Rulesets**, add the app as a bypass actor on the `website` ruleset. Without it, releases still publish but fail to update the website.

The first push of an image creates the `fleetfrog-hub` package as private. Make it public once, under the package's **Package settings**.
