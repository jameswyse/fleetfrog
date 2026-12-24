# Install FleetFrog with Docker Compose

FleetFrog runs as two containers, the hub and its PostgreSQL database. You need a Linux machine with Docker 25 or later and Compose, on x86-64 or ARM64. Your browser and every machine you add must be able to reach it over a private network or VPN.

A coding agent can follow this guide for you, except for two steps that are yours. It should start the hub, then give you the dashboard's address and a set-up code so you can [create your account](#create-your-account). If you want the agent to use FleetFrog, it can then [add the hub as an MCP server](mcp.md), and you choose **Allow access** on the page that opens.

## Start the hub

1. Save [compose.yaml](../compose.yaml) in a folder of its own.

   ```sh
   mkdir fleetfrog
   cd fleetfrog
   curl -fsSLO https://raw.githubusercontent.com/jameswyse/fleetfrog/website/compose.yaml
   ```

2. Create the database password. You never type it again, but PostgreSQL keeps the first one it's given, so leave the file alone afterwards.

   ```sh
   (umask 077 && echo "FLEETFROG_DATABASE_PASSWORD=$(openssl rand -hex 32)" > .env)
   ```

3. Start both containers. The command returns once the hub is ready.

   ```sh
   docker compose up -d --wait
   ```

In Portainer, Dockge or Arcane, create a stack from the contents of `compose.yaml` and set `FLEETFROG_DATABASE_PASSWORD` as one of its environment variables before you deploy it.

If the hub doesn't start, `docker compose logs` says what to change. If port 7420 or 7421 is already in use, change the number before the colon under `ports` in `compose.yaml`, such as `8420:7420`. When you change 7421, also [set the address agents use](#choose-how-agents-connect).

## Create your account

Open `http://<hub machine>:7420`. It asks for a set-up code, so that only someone with access to the hub's machine can create the first account. Get one in the folder with `compose.yaml`:

```sh
docker compose exec hub fleetfrog-hub set-up-code
```

In Portainer, Dockge or Arcane, open a console in the `hub` container and run `fleetfrog-hub set-up-code`.

Enter the code, your name, your email address and a password. The code works once, for an hour, and running the command again gives you another. You can [add people or an OpenID Connect provider](../README.md#sign-in) under **Settings › Authentication** afterwards.

### If nobody can sign in

When you've lost a password, or your OpenID Connect provider isn't working, get a set-up code with the same command. Then open `http://<hub machine>:7420/set-up` and enter it with your email address and a new password. The account with that address becomes an admin and signs out of every other browser, and password sign-in turns on. Clients you've connected keep their access.

## Add a machine

The agent sends the hub the machine's Codex, Claude Code, DeepSeek Harness and Grok Build sessions, unless you turn off **Agent sessions** when you add it. To have the machine itself refuse, whatever the hub asks for, run this there before you add it, from the account that owns your checkouts:

```sh
curl -fsSL https://github.com/jameswyse/fleetfrog/releases/latest/download/install.sh | sh
~/.local/bin/fleetfrog deny sessions
```

If agents should connect through a proxy or on another port, [set their address](#serve-it-over-https) first.

1. Open **Fleet › Add machine** and choose the machine's purpose. It turns **Repositories** and **Agent sessions** on for a development machine and off for any other, and you can change either. Then choose **Create pairing code**.
2. Within ten minutes, run the command it gives you on the machine you're adding. Use the account that owns your checkouts. The machine needs Git, curl and OpenSSH.

The command installs the agent that matches your hub in `~/.local/bin`, pairs it and starts it in the background. On Linux, also run `loginctl enable-linger` if it should keep running after you log out.

The machine appears in **Fleet** within a few seconds. If it doesn't, the command says why. If it appears but stays offline, run `~/.local/bin/fleetfrog status` on it to see where the agent's log is.

On a Mac, `No route to host` in the log means macOS is keeping the agent from your local network. Allow **fleetfrog** in **System Settings › Privacy & Security › Local Network** on that Mac. macOS asks only on the Mac's own screen, so nothing appears if you added it over SSH. A hub that the Mac reaches through a VPN doesn't need this.

If **Repositories** is on, the agent looks for checkouts in `~/Projects`, `~/projects`, `~/code`, `~/src` and `~/dev`. If yours are somewhere else, add that folder in the machine's settings.

Agents connect to port 7421 at the host name in the dashboard's address, and check the hub's own certificate against the pairing code.

## Serve it over HTTPS

Over plain HTTP, anyone who can watch the network can read what you do and take over your session. Use it only on a network you trust, and put an HTTPS reverse proxy in front of port 7420 otherwise. With [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy), this is enough:

```text
fleetfrog.example.com {
	reverse_proxy <hub machine>:7420
}
```

Caddy gets its certificate from Let's Encrypt, which has to reach that name from the internet. If it can't, set Caddy up with a [DNS challenge](https://caddyserver.com/docs/automatic-https#dns-challenge). If all your devices are on a tailnet, you can use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) instead of Caddy.

Another proxy needs to:

- Keep the browser's `Host` header, including a port. Signing in fails with a 403 error otherwise.
- Set `X-Forwarded-Proto` to `https`. Without it, browsers may send the sign-in cookie over plain HTTP, and signing in from an MCP client or through a provider fails.
- Set `X-Forwarded-For` to the visitor's address. The hub pauses sign-in for an address after too many wrong passwords, so without it one person's mistakes stop everyone.
- Forward WebSocket connections.
- Send responses from `/client` straight on without buffering them, and let quiet connections stay open.
- Accept large uploads to `/library-uploads` without buffering them. The limit is 2 GB unless you change it in **Settings › Library**.

If the proxy signs people in itself, let requests to `/mcp`, `/oauth/register`, `/oauth/token`, `/oauth/revoke` and paths under `/.well-known/oauth-` through without that, with their `Authorization` header, because [MCP clients](mcp.md) call them without a browser. Keep `/oauth/authorize` behind it, because people open that page.

Once the dashboard opens through the proxy, let only the proxy reach port 7420, for example by publishing it as `127.0.0.1:7420:7420` when the proxy runs on the same machine.

### Choose how agents connect

Agents don't use the dashboard's proxy. If its host name doesn't lead to the hub's machine, or you changed the published agent port, set the address agents should use in `.env` and run `docker compose up -d --wait` before you pair any machine.

To let agents connect straight to the hub's machine, set its address:

```sh
FLEETFROG_AGENT_URL=wss://<hub machine>:7421
```

To send agents through the proxy too, give them a host name of their own, such as one that forwards to port 7421 on the hub's machine:

```sh
FLEETFROG_AGENT_URL=wss://agents.example.com
FLEETFROG_AGENT_TLS=none
```

The proxy then encrypts their connections, so it needs a certificate from a public authority such as Let's Encrypt. Port 7421 no longer encrypts anything itself. Let only the proxy reach it, for example by publishing it as `127.0.0.1:7421:7421` when the proxy runs on the same machine.

## Keep Library files in a folder

The [Library](design/library.md) keeps its files in the hub's Docker volume. To keep them in a folder instead, such as a mounted NAS, create one that user 1000 can write to. If you've already saved something to the Library, copy its files there first, including the hidden one.

```sh
docker compose stop hub
docker compose run --rm --no-deps -v /mnt/fleetfrog:/to hub cp -R /data/library/. /to
```

Then add the folder to the hub's `volumes` in `compose.yaml` and run `docker compose up -d --wait`.

```yaml
volumes:
  - hub:/data
  - /mnt/fleetfrog:/data/library
```

Mount a NAS on the host rather than through Docker, and use `soft` and `nofail` in `/etc/fstab`. The hub then runs without it, and only the Library's files are unavailable. If the NAS is mounted after the hub starts, run `docker compose restart hub`.

If you lose only the Library's files, get them back from a [backup](#back-up). Everything else stays as it is, and anything saved since the backup stays listed without its files.

```sh
docker compose stop hub
docker compose run --rm -T hub tar --extract --directory=/data/library .fleetfrog-library items < fleetfrog.tar
docker compose up -d --wait
```

Without a backup, start again with an empty Library. Everything saved before stays listed, but without its files.

```sh
docker compose stop hub
docker compose run --rm hub fleetfrog-hub empty-library
docker compose up -d --wait
```

## Back up

One command saves everything to one file: the database, the Library's files and the certificate that paired machines trust. The hub can keep running.

```sh
(umask 077 && docker compose exec -T hub fleetfrog-hub backup > fleetfrog.tar)
```

Wait for "Backup finished". If the command fails, delete the file, because it's incomplete.

Keep the file on another machine with a copy of `compose.yaml` and `.env`. It holds everyone's data and the key to every machine's connection, so keep it private.

The commands on this page use PostgreSQL 18's tools. If you use a database server of your own instead of the one in `compose.yaml`, run the same major version.

PostgreSQL won't start on a volume from another major version, and leaves its data alone. To change versions, stop the hub and back it up with the `compose.yaml` you have now, as step 3 of [a move](#move-to-another-machine-or-address) does, so nothing saved after the backup is left behind. Then [restore](#restore) into a new installation that uses the new one. If you've already replaced the file, first put all of the old one back and run `docker compose up -d --wait`. The database's image and the path of its volume belong together.

## Restore

Restore into a new installation. Put `compose.yaml` and `.env` in a new folder with the backup. If the original is on the same machine, stop it with `docker compose down` and give the new one its own name on the first line of its `compose.yaml`, such as `name: fleetfrog-restored`. The original's data stays in its volumes in case you need it. If its `compose.yaml` keeps the Library in a folder, change that to a new, empty folder that user 1000 owns, because two installations can't share one.

1. Restore the backup.

   ```sh
   docker compose run --rm -T hub fleetfrog-hub restore < fleetfrog.tar
   ```

   A large database takes a while, because PostgreSQL rebuilds the search index and shows no progress while it does. A 7 GB one takes about 10 minutes. If the restore fails or is interrupted, run it again. Add `--replace` if it then says that the installation already has people.

2. The restore ends with a list of the people, machines and clients that can connect again, including any you've removed since the backup. A client you've restricted since has its old access back, and old passwords also work again. If any of that applies, keep the hub private until you've corrected it. In `compose.yaml`, change the ports to `127.0.0.1:17420:7420` and `127.0.0.1:17421:7421`, which a proxy doesn't forward to either. If people sign in only through an OpenID Connect provider, add the redirect URI `http://127.0.0.1:17420/auth/oidc/callback` there until you've finished.

3. Start the hub.

   ```sh
   docker compose up -d --wait
   ```

4. If you changed the ports, open `http://127.0.0.1:17420` on that machine. To open it from another one, run `ssh -L 17420:127.0.0.1:17420 <hub machine>` there first. Remove the people and change the passwords under **Settings › Authentication › Users**, and remove the machines in **Fleet**. Each person removes or restricts their own clients in **Settings › Clients**. Then put the ports back and run the command again.

Everyone has to sign in again. Paired machines reconnect on their own if agents still use the same address. If they don't, [pair them again](#move-to-another-machine-or-address). Sessions deleted since the backup can return, including from your machines, so delete them again. Library items in the trash stay there for another 30 days.

To go back to a backup in the installation you already use, run `docker compose stop hub` first and add `--replace` to the restore. It deletes everything in the installation and needs about as much free disk space as the installation already takes.

## Move to another machine or address

1. On the new machine, make a folder with copies of `compose.yaml` and `.env`. If the dashboard gets a new address behind a proxy, [set the proxy up](#serve-it-over-https). If agents get a new one, change `FLEETFROG_AGENT_URL` in the new `.env`. If the Library is in a folder, make an empty one that user 1000 owns.

2. If people sign in through an OpenID Connect provider and the dashboard gets a new address, add the redirect URI `https://<new address>/auth/oidc/callback` at the provider. If the provider gives people a different ID at each address, called a pairwise subject identifier, make it keep the same IDs. FleetFrog recognises people by that ID.

3. On the old machine, stop the hub, back it up, then remove its containers. The data stays in Docker's volumes.

   ```sh
   docker compose stop hub
   (umask 077 && docker compose run --rm -T hub fleetfrog-hub backup > fleetfrog.tar)
   docker compose down
   ```

   Don't start the old hub again. Machines trust both copies, so some could connect to the old one, and changes made there wouldn't reach the new one.

4. Copy `fleetfrog.tar` to the new folder and [restore it](#restore). You don't need to check its list, because nothing has changed since the backup.

If every address stays the same, point its DNS record at the new machine and you're done. Otherwise, update what still uses the old address:

- **Machines**, if the address agents use has changed. Open each one in **Fleet**, choose **Pair again** under **Settings**, create a code and run the command it gives you on that machine. It keeps its name, settings and history. **Add machine** would list it as a new machine.
- **Clients.** Change the MCP address in each one. A client that signed in has to sign in again, and a [token](mcp.md#use-a-token-instead) keeps working.
- **Links** to the old address stop working unless its proxy redirects them. With Caddy, use `redir https://fleetfrog.example.com{uri}`.

When you've checked the new installation, run `docker compose down --volumes` in the old folder to delete the old data.

## Upgrade

Get the new images and restart. If either command is interrupted, run it again.

```sh
docker compose pull
docker compose up -d --wait
```

The `1` tag in `compose.yaml` gets every version 1 release and never moves you to version 2.

Open dashboards and machines reconnect on their own. When a version changes how data is stored, the hub saves a copy of the database and updates it before it starts. With a large database that takes several minutes, and the dashboard's address says so until it's ready.

Then open each machine in **Fleet** and choose **Update to** the hub's version, or run `fleetfrog update` on it. If its owner has denied updates from the hub, only the second works.

### Go back to the previous version

Set the hub's `image` in `compose.yaml` to the version you used before, such as `ghcr.io/jameswyse/fleetfrog-hub:1.2.0`, then run `docker compose up -d --wait`.

If that version can't read the updated database, it doesn't start, and `docker compose logs hub` says so. Return to the copy the hub saved before the upgrade. You lose everything saved since then.

```sh
docker compose stop hub
docker compose run --rm hub fleetfrog-hub undo-upgrade
docker compose up -d --wait
```

The hub keeps one copy, from the last upgrade that changed the database, in its data folder. If there isn't enough free space for it, the hub logs a warning and upgrades without one. To go back further, restore a backup.
