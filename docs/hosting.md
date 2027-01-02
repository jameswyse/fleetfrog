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
- Send responses from `/client` and `/mobile/v1/live` without buffering them. Set the idle timeout for `/mobile/v1/live` longer than 15 seconds so the connection stays open between heartbeats.
- Accept uploads to `/library-uploads` without buffering them, up to 2 GB or the limit you set in **Settings › Library**.

If the proxy has its own sign-in page, agents and `fleetfrog` can't get past it. Let these paths through without it, and keep their `Authorization` header. FleetFrog checks access to them itself.

- `/mobile/v1`, `/mobile/v1/token`, `/mobile/v1/logout`, `/mobile/v1/sign-in`, `/mobile/v1/notifications`, `/mobile/v1/fleet`, `/mobile/v1/live`, `/mobile/v1/sandboxes`, `/mobile/v1/usage`, `/mobile/v1/usage/period`, `/mobile/v1/limits`, `/mobile/v1/pull-requests`, `/mobile/v1/machines`, `/mobile/v1/sessions` and `/mobile/v1/projects` including their subpaths, for the phone and tablet apps
- `/mcp`, `/oauth/register`, `/oauth/token`, `/oauth/revoke` and everything under `/.well-known/oauth-`, for MCP clients and `fleetfrog`
- `/pair/browser`, for adding a machine by the hub's address
- everything under `/library-uploads` and `/library-downloads`, for agents that save and download files
- everything under `/chat` and `/assets`, for Library items shown in a chat
- everything under `/library-pages`, for web pages opened in the Library or a chat

Keep `/oauth/authorize`, `/fleet/connect`, `/mobile/connect` and `/mobile/v1/authorize` behind the proxy sign-in. People open these in the browser.

Pass through the `FleetFrog-Expires-At` and `FleetFrog-Sign-In` response headers, including on HTTP 401 responses. The apps use them to tell when a sign-in expires and whether you disconnected a device.

To disconnect a lost phone or tablet, open your profile in the dashboard and remove it under **Connected devices**. This ends the app's access to this hub. The browser keeps its own sign-in.

## Send notifications to an iPhone or iPad

The hub can send notifications directly to Apple if you have a push key for the team that signs the app. The app uses the bundle ID `dev.fleetfrog.app`. A key from another team won't work with a TestFlight build. Leave these settings out to keep notifications off.

Keep the private `.p8` file outside the hub's data directory and source control. Give the hub's user (UID 1000) read access. Beside `compose.yaml`, add a `compose.override.yaml` like this, using the path to your file.

```yaml
services:
  hub:
    secrets:
      - apple_push
    environment:
      FLEETFROG_APNS_KEY_FILE: /run/secrets/apple_push
      FLEETFROG_APNS_KEY_ID: ${FLEETFROG_APNS_KEY_ID}
      FLEETFROG_APNS_TEAM_ID: ${FLEETFROG_APNS_TEAM_ID}
secrets:
  apple_push:
    file: /etc/fleetfrog/apple-push.p8
```

Set the key ID and team ID in the stack's environment or its private `.env` file. Run `docker compose up -d`. Allow outbound HTTPS to `api.push.apple.com` for TestFlight and releases, or `api.sandbox.push.apple.com` for development builds. The key must support that environment. You don't need to expose the hub to the internet.

Then [turn notifications on in the app](mobile.md). Apple receives the device token and notification. Approvals omit request details. A reset can name the provider and limit. To review a request, the phone still needs a connection to the hub and a browser sign-in.

Approvals wait two minutes, or ten minutes if the request is open in a browser. Each kind of notification has its own limit of three a day. Between 9 pm and 8 am in the device's last reported time zone, the hub holds notifications until morning and groups each kind that still applies.

Apple can hold a notification for up to an hour while your device is offline. The hub asks Apple to drop it sooner if quiet hours start, your sign-in expires or the request or reset expires. A notification already with Apple can still arrive after someone handles a request or you sign out. If the hub can't connect or Apple rejects a notification, the hub tries again after 15 minutes while the item still applies. If the connection drops after sending, the hub skips the retry to avoid duplicates.

A Mac has its own switches. Turn off reset notifications on one device if you only want them on the other.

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

## Send traces to an OpenTelemetry receiver

To find out why a page is slow, connect an OTLP/HTTP receiver that accepts JSON. The hub sends operation names, timings, outcomes and trace and span IDs. It leaves out query text, SQL parameters, session contents and error messages. Anyone with access to the receiver can see which operations ran and when.

Set these variables in the hub's environment. This example adds the hub to a receiver's existing Docker network. Keep the default network too, so the hub can reach PostgreSQL.

```yaml
services:
  hub:
    environment:
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: http://victoriatraces:10428/insert/opentelemetry/v1/traces
      FLEETFROG_TRACE_VIEWER_URL: https://grafana.example.org/explore
    networks: [default, traces]

networks:
  traces:
    external: true
    name: victoriatraces-ingest
```

Use the receiver's full ingestion URL. For a receiver on the standard OTLP/HTTP port, that might be `https://traces.example.org:4318/v1/traces`. The hub sends directly, without a proxy or redirects. Use HTTPS unless the receiver is on a trusted private network or loopback. For HTTP, the hub checks every address the name resolves to at startup and whenever it connects. Leave credentials, queries and fragments out of this URL.

The viewer link is optional. Use an HTTP or HTTPS address that opens in your browser. You can include a query to open a particular Grafana view. Administrators can see the whole link, so leave out secrets.

Run `docker compose up -d --wait`, then sign in as an administrator and open **Settings › Operations › Tracing**. Tracing starts off. The switch takes effect without a restart and the hub remembers it. If you change the receiver URL, tracing starts off for the new address. Look for the service `fleetfrog-hub` in your viewer.

The hub sends all recorded traces while tracing is on, so you can find slow and failed requests. Set storage and retention limits on the receiver. If it falls behind, the hub drops traces instead of making requests wait. When you turn tracing off, the hub gives pending batches up to three seconds to finish.

On a synthetic hub with 20,000 sessions, two Sessions requests per second and one background job every two seconds, tracing raised CPU time from 0.90 to 1.07 seconds over 12 seconds. The median request took 19 ms with tracing off and 20 ms with it on. Under continuous load the same work took 4.09 CPU seconds with tracing off and 5.03 with it on. The median request went from 67 to 74 ms. [How we measured it](development/tracing.md#measure-the-cost-of-tracing).
