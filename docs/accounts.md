# Accounts and sign-in

The first account is an admin. Admins can add more people in **Settings › Users**.

## What people can do

|                                                                | Users | Admins |
| -------------------------------------------------------------- | ----- | ------ |
| Use their own projects, Library, sessions and usage            | Yes   | Yes    |
| See every machine's repos, and fetch, pull, clone and stash    | Yes   | Yes    |
| Discard or delete work in repos, and use the archive and trash | No    | Yes    |
| Open Fleet and add machines                                    | No    | Yes    |
| Manage people and hub settings                                 | No    | Yes    |

Projects, sessions, Library items and connected clients are private to each person. Admins can see how much [Library storage](library.md#storage) each person uses, but can't open their files.

You stay signed in for 30 days after your last visit.

## Use a sign-in provider

You can let people sign in through an OpenID Connect provider, such as Authentik.

1. In FleetFrog, open **Settings › OpenID Connect** and copy the redirect URI.
2. In your provider, create a confidential client that uses that redirect URI.
3. Back in FleetFrog, enter the issuer URL, client ID, client secret and a name for the sign-in button, then sign in through the provider with your admin account. FleetFrog saves the settings and turns on OpenID Connect only after you sign in.

Finish signing in within 10 minutes, in the browser where you started.

People get an account the first time they sign in. If they already have one with the same email address, they keep it, as long as the provider sends `email_verified` as `true`. Authentik sends `false` until you [change its email scope mapping](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/verify-email-address/). Otherwise, they can sign in as they did before and link the provider in **Settings › Profile**.

You can also set two groups, which FleetFrog reads from the `groups` claim:

- **Admin group**: when people sign in through the provider, members become admins and everyone else becomes a user.
- **Sign-in group**: only its members can sign in through the provider.

You can change the name and groups without entering the client secret again. If you change the issuer URL or client ID, enter the secret for that client.

Keep **Email and password** on too, so you can still sign in when the provider isn't working. To change the client or groups, you need another way to sign in. After you confirm the changes by signing in through the provider, everyone else is signed out.

## If nobody can sign in

On the hub's machine, in the folder with `compose.yaml`, get a new set-up code:

```sh
docker compose exec hub fleetfrog-hub set-up-code
```

Add `/set-up` to the address you open the dashboard with, such as `https://fleetfrog.example.com/set-up`. Enter the code with your account's email address and a new password. That account becomes an admin, and password sign-in turns on.

## Turn sign-in off

On a network that only you use, you can run the hub without sign-in. Add this to the hub's `environment` in `compose.yaml`, then run `docker compose up -d --wait`:

```yaml
FLEETFROG_AUTH_MODE: none
FLEETFROG_ALLOWED_HOSTS: fleetfrog.example.com
```

List the names you open the dashboard with, separated by commas. The hub then refuses other names so other websites can't use it through your browser. `localhost` and IP addresses always work.

Anyone who can open the dashboard is then an admin. Projects, sessions, the Library and plan limits need an account, so they're off. The hub won't start this way if it holds plan limits, has collected sessions or someone has written to Projects or the Library through the dashboard. You also can't set up [automatic bucket backups](backups.md#back-up-to-a-bucket-automatically), so [back up with a command](backups.md#back-up).

## Profile pictures

People without a picture get one from [Gravatar](https://gravatar.com). Your browser sends Gravatar a hash of the person's email address to fetch it. Admins can turn this off in **Settings › Sign-in**.
