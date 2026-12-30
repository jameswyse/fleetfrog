# Host the hub

This guide covers HTTPS, how machines reach the hub and where the Library keeps its files. To set up a hub, start with [Install FleetFrog](install.md). To back up, restore or move one, see [Back up, restore and move](backups.md).

The hub uses two ports:

| Port | Used by                                             |
| ---- | --------------------------------------------------- |
| 7420 | The dashboard, your agents over MCP and `fleetfrog` |
| 7421 | The FleetFrog agent on each machine                 |

## Serve it over HTTPS

Without HTTPS, anyone who can watch your network can read what you do and use your session. Use plain HTTP only on a network you trust. Most MCP clients also need HTTPS to sign in.

Put a reverse proxy in front of port 7420. With [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy), this is enough:

```text
fleetfrog.example.com {
	reverse_proxy <hub machine>:7420
}
```

Caddy gets its certificate from Let's Encrypt, which has to reach that name from the internet. If it can't, use a [DNS challenge](https://caddyserver.com/docs/automatic-https#dns-challenge).

If all your devices are on a tailnet, you can use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) instead.

Once it works, let only the proxy reach port 7420. If the proxy runs directly on the hub's machine:

1. In the Caddyfile, change `<hub machine>:7420` to `127.0.0.1:7420` and reload Caddy.
2. In `compose.yaml`, publish the port as `127.0.0.1:7420:7420`, then run `docker compose up -d --wait`.

If other devices can still reach port 7420, tell the hub which proxies can report a visitor's address. Before you set `FLEETFROG_TRUSTED_PROXIES`, sign in with a password through the proxy and run `docker compose logs hub`. Check the address in the warning against your proxy or its Docker gateway. Docker can change the address the hub sees.

Some Docker setups, such as rootless Docker, show the hub the same address for direct visits and visits through the proxy. If yours does, let only the proxy reach port 7420. Otherwise, add the proxy's address to the hub's `environment` in `compose.yaml`. Separate several addresses or ranges with commas. Run `docker compose up -d --wait` to apply the change.

```yaml
FLEETFROG_TRUSTED_PROXIES: 192.0.2.10
```

### Settings for other proxies

Caddy does all of this for you. Another proxy needs to:

- Keep the browser's `Host` header, including the port. Otherwise signing in fails with a 403 error.
- Set `X-Forwarded-Proto` to `https`. Otherwise MCP clients and sign-in providers can't sign in.
- Set `X-Forwarded-For` to the visitor's address. Otherwise one person's wrong passwords pause sign-in for everyone.
- Forward WebSocket connections and let quiet connections stay open.
- Send responses from `/client` without buffering them.
- Accept uploads to `/library-uploads` without buffering them, up to 2 GB or the limit you set in **Settings › Library**.

If the proxy has its own sign-in page, agents and `fleetfrog` can't get past it. Let these paths through without it, and keep their `Authorization` header. FleetFrog checks access to them itself.

- `/mobile/v1`, `/mobile/v1/token`, `/mobile/v1/logout`, `/mobile/v1/fleet`, `/mobile/v1/usage`, `/mobile/v1/pull-requests`, and `/mobile/v1/machines`, `/mobile/v1/sessions` and `/mobile/v1/projects` including their subpaths, for the phone and tablet apps
- `/mcp`, `/oauth/register`, `/oauth/token`, `/oauth/revoke` and everything under `/.well-known/oauth-`, for MCP clients and `fleetfrog`
- everything under `/library-uploads` and `/library-downloads`, for agents that save and download files
- everything under `/chat` and `/assets`, for Library items shown in a chat
- everything under `/library-pages`, for web pages opened in the Library or a chat

Keep `/oauth/authorize`, `/mobile/connect` and `/mobile/v1/authorize` behind the proxy sign-in. People open these in the browser.

To disconnect a lost phone or tablet, open your profile in the dashboard and remove it under **Connected devices**. This ends the app's access to this hub. The browser keeps its own sign-in.

## Choose how machines connect

The FleetFrog agent on each machine connects to port 7421 at the host name you open the dashboard with. It doesn't go through the dashboard's proxy.

If that name doesn't lead to the hub's machine, or you changed the port, tell the agents which address to use. Set it before you add any machines, in `.env`:

```sh
FLEETFROG_AGENT_URL=wss://<hub machine>:7421
```

Then run `docker compose up -d --wait`.

### Send machines through a proxy

Give agents their own host name in the proxy, forward it to port 7421 on the hub's machine, and set both of these in `.env`:

```sh
FLEETFROG_AGENT_URL=wss://agents.example.com
FLEETFROG_AGENT_TLS=none
```

The proxy needs a certificate from a public authority, such as Let's Encrypt. Port 7421 no longer encrypts anything itself, so let only the proxy reach it.

## Keep Library files in a folder

The [Library](library.md) keeps its files in the hub's Docker volume. To use a folder instead, such as one on a NAS:

1. Create a folder that user 1000 can write to.
2. If you've already saved something to the Library, copy its files there:

   ```sh
   docker compose stop hub
   docker compose run --rm --no-deps -v /mnt/fleetfrog:/to hub cp -R /data/library/. /to
   ```

3. Add the folder to the hub's `volumes` in `compose.yaml`:

   ```yaml
   volumes:
     - hub:/data
     - /mnt/fleetfrog:/data/library
   ```

4. Run `docker compose up -d --wait`.

Mount a NAS on the host, not through Docker, and use `soft` and `nofail` in `/etc/fstab`. If the NAS is offline, you can't open the Library's files or make a backup. Everything else works. If you mount it after the hub starts, run `docker compose restart hub`.

If you lose the files, you can [get them back from a backup](backups.md#restore-only-the-librarys-files).

## Turn off the check for new versions

Once a day, the hub asks fleetfrog.dev for the latest version of FleetFrog so it can tell admins about it. So that we can count how many hubs are in use, it also sends:

- the hub's version
- whether the hub is up to a week old, up to a month old or older
- whether this is its first check this week or this month

It sends no ID, no names and nothing about how you use FleetFrog. The count doesn't include your IP address. The website's request logs on Cloudflare can, for up to 31 days.

**Check for updates**, in the account menu and **Settings › About**, sends none of these details and isn't counted. It works with the daily check off too.

To turn off the daily check, add this to the hub's `environment` in `compose.yaml`, then run `docker compose up -d --wait`:

```yaml
FLEETFROG_CHECK_FOR_RELEASES: "false"
```
