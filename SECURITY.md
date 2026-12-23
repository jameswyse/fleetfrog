# Security

Report a vulnerability privately through [GitHub's vulnerability reporting](https://github.com/jameswyse/fleetfrog/security/advisories/new) rather than in a public issue. Include the version, what an attacker can do and the steps to reproduce it.

Only the latest release receives fixes.

A new hub needs a set-up code from the hub's machine before anyone can use it. With `FLEETFROG_AUTH_MODE=none`, a hub has no sign-in, so anyone who can reach its dashboard port can see every repository and ask agents to run actions. That is what the setting is for, not a vulnerability. Agents still run only the named actions they support, never commands from the hub, and refuse any action their owner's policy denies.

An agent runs Git in the repositories it finds, so a repository's own Git settings, such as its filters and `core.sshCommand`, run as they would in your terminal. Cloning doesn't bring those settings, but copying a folder with its `.git` does.
