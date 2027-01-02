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

The [release workflow](../../.github/workflows/release.yml) runs on every push to `main`. While changesets are pending, it keeps a pull request named "chore(release): version packages" up to date. That pull request runs [`scripts/release/version.sh`](../../scripts/release/version.sh). The script runs `pnpm changeset version`, which bumps every package and writes the changes into each package's `CHANGELOG.md`. [`@changesets/changelog-github`](https://github.com/changesets/changesets/tree/main/packages/changelog-github) ends each entry with a link to the pull request that added its changeset, or to the commit when it was pushed straight to `main`. It looks them up with the release app's token, so `pnpm changeset version` fails locally without a `GITHUB_TOKEN` in the environment or in a `.env` file. The script then sets the hub image's tag in `compose.yaml` to the new major version and runs `pnpm screenshots`, so the screenshots in the README and on the website, and the website's social preview image, show the interface being released. If the screenshots can't be taken, the pull request keeps the previous ones and the workflow run fails, so re-run it if it is the newest run on `main` and the browser failed to install, or fix [`tools/demo/screenshots.ts`](../../tools/demo/screenshots.ts) before you merge it.

Its **Hub image** check upgrades the last published version, from its public image and Git tag, to the new one, goes back with `undo-upgrade` if the database changed, and upgrades again. The release workflow repeats this before it drafts a release, and when you run it by hand, so a failure stops the release. To run it yourself on Linux, build the agent and the hub image, then run `pnpm test:compose:release <image>`.

Its **Agents on macOS** and **Mac release build** checks wait for the Linux checks and use GitHub's Macs. The Windows agent and mobile workflows don't run on it. To run any of them on the release candidate yourself, start them on its branch. GitHub doesn't count a manual run towards the pull request's checks, so read each run's result in the Actions tab before you merge:

```sh
gh workflow run ci.yml --ref changeset-release/main -f macos=true
gh workflow run agent-windows.yml --ref changeset-release/main
gh workflow run mobile-ios.yml --ref changeset-release/main
gh workflow run mobile-android.yml --ref changeset-release/main
```

Before you merge it for a minor or major release, hunt for bugs in the release candidate, one theme at a time: deleting and moving files, access and privacy, and the release's main feature, used as a person would use it.

Merging it releases the version. The workflow then:

1. Builds the agent for Linux on x86-64 and ARM, linked statically against musl so it runs on any distribution, for macOS on Apple silicon, and for Windows on x86-64 and ARM. It sets `FLEETFROG_RELEASE`, which marks the build as one that can update itself. The **Windows agent** workflow sets it too, so a PC with one of its builds moves to the next release.
2. [Signs and notarises](#signing-the-mac-agent) the Mac app, its disk image and the standalone Mac agent.
3. Signs `SHA256SUMS` with the [release keys](#the-signing-keys) and prepares a draft GitHub release. It includes the five FleetFrog binaries, `FleetFrog.dmg` for installation, `FleetFrog.zip` for the install command and app updates, `install.sh`, `SHA256SUMS` and its signatures. Its notes merge the version's sections from every changelog.
4. Builds the hub image for `linux/amd64` and `linux/arm64`, publishes the full version, such as `ghcr.io/jameswyse/fleetfrog-hub:1.0.0`, and attests its digest.
5. Publishes the draft as the latest GitHub release with its version tag, such as `v1.0.0`.
6. Tags the same image digest with the major version, such as `1`, the minor version, such as `1.0`, and `latest`.
7. Points the `website` branch at the release's commit, using the [release app](#setting-up-the-release-app). Workers Builds deploys [fleetfrog.dev](https://fleetfrog.dev) from that branch, so the website changes only when a version is released.

The workflow marks the GitHub release as Latest. The [website](../../apps/site/README.md) links to its binaries. [`compose.yaml`](../../compose.yaml) uses the major version's tag, and the dashboard pins the installer and agent to the hub version.

**Prepare the GitHub release** stops before signing the checksums if a release or draft already exists for that version. If an upload stopped partway through, discard the incomplete draft before rerunning the failed jobs. Never delete a published release.

For a later failure, rerun the failed jobs in the same workflow run. Keep the completed draft so the retry uses the same signed files. If the full version tag fails, the retry uses both saved image digests. Tagging and publishing use the original draft ID, so a retry cannot publish a replacement draft for the same version. If promotion fails, the published release and full version stay available while you retry the remaining tags and website update.

If a build needs a code fix, check for an unpublished draft first. Discard it before pushing the fix to `main` without a changeset. The next run builds the same version.

## Checking a release

The workflow attests where each binary and the image came from. Check them with the GitHub CLI:

```sh
gh attestation verify fleetfrog-linux-x86_64 --repo jameswyse/fleetfrog
gh attestation verify oci://ghcr.io/jameswyse/fleetfrog-hub:1.0.0 --repo jameswyse/fleetfrog
```

## The signing keys

Each release signs its `SHA256SUMS`, which the agent uses to check a download before installing it. There are two keys. To fool an agent from 2.0 or later, someone would have to break both algorithms. Earlier agents and `install.sh` check only Ed25519.

| Key       | Signature                  | Secret                | Checked by                                 |
| --------- | -------------------------- | --------------------- | ------------------------------------------ |
| Ed25519   | `SHA256SUMS.sig`           | `RELEASE_SIGNING_KEY` | Agents, and `install.sh` with `ssh-keygen` |
| ML-DSA-87 | `SHA256SUMS.ml-dsa-87.sig` | `RELEASE_ML_DSA_KEY`  | Agents from 2.0                            |

Quantum computers are expected to break Ed25519, and [NIST](https://csrc.nist.gov/projects/crypto-transitions/timelines) disallows it on its own after 2027. ML-DSA-87 is designed to resist them. The Ed25519 signature stays, for older agents and in case someone finds a flaw in ML-DSA.

`install.sh` can't check ML-DSA, because few computers have a tool that can. It comes from the same GitHub release as the files it checks, so a first install relies on GitHub and HTTPS.

Both secrets hold a private key file's contents. They belong to the `release` environment, which only runs on `main` can use, so a pull request can't read them. The two keys don't protect against someone who can read that environment.

The Ed25519 public key is in [`install.sh`](../../scripts/release/install.sh) as `release_key` and in the agent as `RELEASE_KEYS` in [`signature.rs`](../../apps/agent/src/update/signature.rs). The ML-DSA-87 public key is [`release-key.ml-dsa-87.pem`](../../apps/agent/src/update/release-key.ml-dsa-87.pem), which the agent includes when it's built. The workflow checks each new signature against these copies, so a wrong or missing secret stops the GitHub release and leaves the moving image tags unchanged.

If a wrong secret stops a release:

1. Save the private key from your password manager to a file, set the secret from it as in [step 4](#create-an-ml-dsa-87-key), then delete the file. Don't paste the key when `gh secret set` asks for it, because it reads only the first line.
2. Run `gh run rerun <run ID> --failed`.

If the public key is the wrong one, fix it on `main` without a changeset. That releases the same version.

To check a release by hand, download `SHA256SUMS`, `SHA256SUMS.sig` and the file you want to check, such as `fleetfrog-linux-x86_64`, into one folder. Then run:

```sh
echo 'releases@fleetfrog.dev ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEsrE7jwC7DdJ4pIDehO+UYjB5F4GRznUVT8S4iHmse' > allowed_signers
ssh-keygen -Y verify -f allowed_signers -I releases@fleetfrog.dev -n fleetfrog-release -s SHA256SUMS.sig < SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
```

Every release from 2.0 also has `SHA256SUMS.ml-dsa-87.sig`. Don't trust one without it. Download it with the public key from this repository, then check it with OpenSSL 3.5 or later:

```sh
openssl pkeyutl -verify -rawin -pubin -inkey release-key.ml-dsa-87.pem -in SHA256SUMS -sigfile SHA256SUMS.ml-dsa-87.sig
```

### Create an ML-DSA-87 key

Run these from the repository with OpenSSL 3.5 or later. To [replace the key](#replace-a-key), use new names for both files and the secret, so the current ones keep working.

1. Create the private key and save its public half. Each command stops if its file already exists.

   ```sh
   (umask 077 && set -C && mkdir -p ~/.config/fleetfrog-release && openssl genpkey -algorithm ML-DSA-87 -provparam ml-dsa.output_formats=seed-only > ~/.config/fleetfrog-release/ml-dsa-87.pem)
   (set -C && openssl pkey -in ~/.config/fleetfrog-release/ml-dsa-87.pem -pubout > apps/agent/src/update/release-key.ml-dsa-87.pem)
   ```

2. Save the contents of the private key file in a password manager. Copy it back out and check that this prints nothing:

   ```sh
   (stty -echo; trap 'stty echo' EXIT; openssl pkey -pubout | diff - apps/agent/src/update/release-key.ml-dsa-87.pem)
   ```

   It waits for you to paste the key and press Enter. The key stays hidden while you paste it.

3. Sign a test file the way the workflow does. This prints nothing when the keys match:

   ```sh
   echo test > /tmp/SHA256SUMS
   RELEASE_ML_DSA_KEY="$(cat ~/.config/fleetfrog-release/ml-dsa-87.pem)" pnpm exec node scripts/release/sign-checksums.mjs /tmp/SHA256SUMS apps/agent/src/update/release-key.ml-dsa-87.pem
   ```

4. Add the secret before you merge the public key, or the next release stops.

   ```sh
   gh secret set RELEASE_ML_DSA_KEY --env release --repo jameswyse/fleetfrog < ~/.config/fleetfrog-release/ml-dsa-87.pem
   ```

5. Delete the private key file. The password manager now has the only copy you can read, because GitHub never shows a secret again.

   ```sh
   rm ~/.config/fleetfrog-release/ml-dsa-87.pem
   ```

6. Open a pull request with the public key.

### Replace a key

An agent trusts only the keys it was built with, and it can skip versions when it updates. So to replace a key, publish signatures from both the old and the new key:

1. Create the new key under a new name, with its own secret and its own signature file, such as `SHA256SUMS.ml-dsa-87-2.sig`.
2. Have the workflow sign and check both files, and build agents that check only the new one. Agents that only know the old key can then still update. For Ed25519, change `install.sh` to download the new file and carry the new key in the same pull request. A test checks that it and the agent have the same key.
3. Stop publishing the old file once you no longer need to update those agents. Anyone still running one has to run the install script again.

If a private key leaks, replace it straight away. Installed agents trust it until they update.

Keep a backup of each private key. If one is lost, installed agents can't update until someone runs the install script on each computer.

## Signing the Mac agent

The `sign-macos` job signs the standalone Mac agent with an Apple Developer ID certificate and has Apple notarise it, using [`scripts/release/sign-macos.sh`](../../scripts/release/sign-macos.sh). If it fails, nothing is published. The job runs none of FleetFrog's own code, so the build and its dependencies never share a machine with the key.

The `sign-mac-app` job does the same for the Mac app, which holds the agent, menu bar and commands together. Both signing jobs must finish before the workflow pushes any hub images. Agents installed without the app look for `fleetfrog-macos-aarch64` by name when they update, so keep it in every release.

| File                      | Signing identifier         | What it's for                                            |
| ------------------------- | -------------------------- | -------------------------------------------------------- |
| `fleetfrog-macos-aarch64` | `fleetfrog`                | Updates for a Mac agent installed without the app        |
| `FleetFrog.zip`           | `net.fleetfrog.app`        | The Mac app, for the install command and its own updates |
| `FleetFrog.dmg`           | `net.fleetfrog.disk-image` | The same app, to drag to Applications                    |

The agent's tests on macOS package that app and its disk image with a signature that needs no certificate, then run the app from the image.

macOS remembers what someone allowed by the signing identifier and the team, so never change an identifier. A test showed that a new one loses access to the local network. macOS also tells programs apart by the UUID the linker gives them, so each build has its own.

To rehearse signing, run the workflow by hand on `main`. A manual run builds and signs the Mac agent and app, and keeps them as workflow artifacts, but never publishes them.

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
