# How FleetFrog protects your data

This page lists what FleetFrog encrypts, signs and stores, and what depends on something else. Quantum computers are expected to break some of the older methods one day, so FleetFrog is replacing them with ones designed to resist that.

## Connections

**Between the hub and your machines.** Unless you turn this off with `FLEETFROG_AGENT_TLS=none`, such as to [send machines through a proxy](hosting.md#send-machines-through-a-proxy), each machine remembers the hub's own certificate when you add it, and connects only to a hub that has it. These connections use TLS 1.3 with X25519 and ML-KEM-768 together, so someone who records one today can't read it later with a quantum computer. The certificate uses ML-DSA-65.

Agents from before version 2 check a P-256 certificate instead, until you update them. Newer agents keep it as a fallback, so going back to an older version or restoring an older backup doesn't disconnect them. When an agent uses the fallback, it says so in its log.

**Between two machines.** [Sending files](fleet.md#who-can-read-the-files) has its own encryption that the hub can't read. It uses X25519 and ML-KEM-768 too. The machines check each other with ML-DSA-65 certificates, or Ed25519 ones if you linked them with a code from version 1.6 or earlier.

**Between your browser and the hub.** The dashboard uses plain HTTP until you [set up HTTPS](hosting.md#serve-it-over-https). Until then, anyone who can watch your network can read it and use your session.

## Releases

Every release from version 2 has two signatures, one Ed25519 and one ML-DSA-87. From version 2, the agent needs both before it installs an update. The install script checks only the Ed25519 one, because few computers have a tool that can check ML-DSA. [Releasing](development/releasing.md#the-signing-keys) explains how to check a release yourself.

## What the hub stores

- Passwords are hashed with scrypt.
- The hub keeps only a hash of each machine's token, each sign-in and each token you give an agent or app.
- Keys for services you connect, such as GitHub, Tailscale and a backup bucket, are in the database unencrypted, and so are your sessions. Library files aren't encrypted either. Protect the disks that hold them, and your backups.
- [Encrypted backups](backups.md#encrypt-automatic-backups) use X25519 and ML-KEM-768 together.

## What depends on others

- If you put the dashboard behind a proxy, browsers check the proxy's certificate. So do machines, if you send them through one. It usually comes from a public authority such as Let's Encrypt. The authority decides when to offer certificates designed to resist quantum computers.
- Downloads come from GitHub over HTTPS. A first install relies on that, and so do GitHub's records of where each file was built.
- Apple's signature and checks cover the Mac app and agent.
- If you use Tailscale, how it encrypts your network is up to Tailscale.
