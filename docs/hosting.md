# Install FleetFrog with Docker Compose

FleetFrog runs as two containers, the hub and its PostgreSQL database. You need a Linux machine with Docker 25 or later and Compose, on x86-64 or ARM64. Your browser and every machine you add must be able to reach it over a private network or VPN.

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

If the hub doesn't start, `docker compose logs hub` says what to change.

## Create your account

Open `http://<hub machine>:7420`. It asks for a set-up code, so that only someone who can see the hub's log can create the first account. The hub prints the code when it starts.

```sh
docker compose logs hub
```

In Portainer, Dockge or Arcane, open the `hub` container's log instead.

Enter the code, your name, your email address and a password. The code works once, for an hour. To get another, run `docker compose restart hub` and use the last code in the log. You can [add people or an OpenID Connect provider](../README.md#sign-in) under **Settings › Authentication** afterwards.

### If nobody can sign in

When you've lost a password, or your OpenID Connect provider isn't working, get a new code from the hub's container:

```sh
docker compose exec hub fleetfrog-hub set-up-code
```

In Portainer, Dockge or Arcane, open a console in the `hub` container and run `fleetfrog-hub set-up-code`.

Then open `http://<hub machine>:7420/set-up` and enter it with your email address and a new password. The account with that address becomes an admin and signs out of every other browser, and password sign-in turns on. Clients you've connected keep their access.

## Add a machine

If agents should connect through a proxy or on another port, [set their address](#serve-it-over-https) first.

1. Open **Fleet › Add machine**. On the machine you're adding, use the account that owns your checkouts, and check that Git, curl and OpenSSH are installed.
2. Run the install command from the dashboard. It installs the agent that matches your hub in `~/.local/bin`, which has to be on your `PATH`.
3. Choose **Create pairing code** and run the `fleetfrog pair` command it shows within ten minutes. To keep the machine's sessions off the hub, run `fleetfrog deny sessions` next.
4. Start the agent and keep it running.

   ```sh
   fleetfrog service install
   ```

   On Linux, also run `loginctl enable-linger` if it should keep running after you log out.

The machine appears in **Fleet** within a few seconds. If it doesn't, run `fleetfrog status` on it. Agents connect to port 7421 at the host name in the dashboard's address, and check the hub's own certificate against the pairing code.

## Serve it over HTTPS

Over plain HTTP, anyone who can watch the network can read what you do and take over your session. Use it only on a network you trust, and put an HTTPS reverse proxy in front of port 7420 otherwise. With [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy), this is enough:

```text
fleetfrog.example.com {
	reverse_proxy <hub machine>:7420
}
```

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

## Back up

Stop the hub so the database and files match, save both, then start it again.

```sh
umask 077
docker compose stop hub
docker compose exec -T postgres pg_dump -U fleetfrog -Fc fleetfrog > fleetfrog.dump
docker compose run --rm -T --no-deps hub tar -C /data -c . > fleetfrog-data.tar
docker compose start hub
```

`fleetfrog.dump` holds your projects, accounts and coding sessions. `fleetfrog-data.tar` holds the Library's files and the certificate that paired machines trust. Keep them together and private, with a copy of `compose.yaml` and `.env`.

## Restore

Restore into a new installation. Put `compose.yaml` and `.env` in a new folder with the backup. If the original is on the same machine, stop it with `docker compose down` and give the new one its own name on the first line of its `compose.yaml`, such as `name: fleetfrog-restored`. The original's data stays in its volumes in case you need it.

1. Restore the database and the files. If the Library is in a folder, user 1000 needs to own it.

   ```sh
   docker compose up -d --wait postgres
   docker compose exec -T postgres pg_restore -U fleetfrog -d fleetfrog --exit-on-error < fleetfrog.dump
   docker compose run --rm -T --no-deps hub tar -C /data -x < fleetfrog-data.tar
   ```

2. The backup also brings back clients, machines and sessions you've removed since. If there are any, [remove them again](design/history-walkthrough.md#restore-a-backup-without-reopening-deleted-sessions) now, while nobody can reach the hub.

3. If you've removed people or changed passwords since the backup, keep the hub private until you've corrected them, because those people and the old passwords work again. In `compose.yaml`, change the ports to `127.0.0.1:17420:7420` and `127.0.0.1:17421:7421`, which a proxy doesn't forward to either.

4. Start the hub.

   ```sh
   docker compose up -d --wait
   ```

5. If you changed the ports, open `http://127.0.0.1:17420` on that machine. Remove the people and change the passwords under **Settings › Authentication › Users**, then put the ports back and run the command again.

Paired machines reconnect on their own if the new installation has the original's address.

## Upgrade

[Back up](#back-up), then get the new images and restart.

```sh
docker compose pull
docker compose up -d --wait
```

The `1` tag in `compose.yaml` gets every version 1 release and never moves you to version 2. An older hub refuses a database that a newer one has used. To go back, [restore](#restore) the backup with the earlier version in the image's tag, such as `fleetfrog-hub:1.2.3`.

Then open each machine in **Fleet** and choose **Update to** the hub's version, or run `fleetfrog update` on it. If its owner has denied updates from the hub, only the second works.
