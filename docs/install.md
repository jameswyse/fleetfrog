# Install FleetFrog

FleetFrog has two parts. The **hub** runs in Docker on one machine and serves the dashboard. The **agent** is a small program that runs on each computer you add.

You need:

- a Linux machine for the hub, on x86-64 or ARM64, with Docker 25 or later and Compose
- a private network or VPN that lets your browser and your computers reach it

A coding agent can follow this guide for you. It can do everything except create your account.

## 1. Start the hub

```sh
mkdir fleetfrog && cd fleetfrog
curl -fsSLO https://raw.githubusercontent.com/jameswyse/fleetfrog/website/compose.yaml
(umask 077 && echo "FLEETFROG_DATABASE_PASSWORD=$(openssl rand -hex 32)" > .env)
docker compose up -d --wait
```

The third command creates a database password in `.env`. You never need to type it, but keep the file, because the database only accepts the first password it was given.

If you use Portainer, Dockge or Arcane, create a stack from [compose.yaml](../compose.yaml) and set `FLEETFROG_DATABASE_PASSWORD` to a long random password.

If the hub doesn't start, check `docker compose logs`. If the logs are empty, check `docker compose ps -a` and whether Docker has enough memory.

If port 7420 or 7421 is in use, change the number before the colon under `ports` in `compose.yaml`, such as `8420:7420`. If you change 7421, also [set the address machines use](hosting.md#choose-how-machines-connect). Run `docker compose up -d --wait` again.

## 2. Create your account

Get a set-up code. It works once and lasts an hour.

```sh
docker compose exec hub fleetfrog-hub set-up-code
```

In Portainer, Dockge or Arcane, open a console in the `hub` container and run `fleetfrog-hub set-up-code`.

Open the dashboard at the hub's private address, such as `http://192.168.1.20:7420`. Use the port you chose if you changed 7420. Pick a name or IP address all your computers can reach because pairing codes use it too. Enter the code and choose a password.

## 3. Add your computers

With FleetFrog 2.0 or later, you can [install the Mac app](fleet.md#add-a-mac) on a Mac with Apple silicon and macOS 14 or later.

To install from the command line on Linux or a Mac, which also installs the app, follow these steps.

1. Open **Fleet** and choose **Add machine**. Choose what the computer is for and whether to send its coding sessions to the hub. Then choose **Create pairing code**.
2. Run the command it gives you on the computer you're adding, from the account that owns your repos.

The computer appears in Fleet within a few seconds. [Fleet](fleet.md#add-a-machine) covers what the computer needs and what to do if it doesn't appear.

The agent always reports which coding agents are installed, and their versions.

## Next steps

- [Set up HTTPS](hosting.md#serve-it-over-https). Most coding agents need it to connect, and it stops others on the network from reading what you do.
- [Connect your coding agents](mcp.md) so they can use your projects, sessions and Library.
- [Set up backups](backups.md).
- Once HTTPS works, open FleetFrog on your phone and add it to your home screen, from Safari's **Share** menu or Chrome's menu.

## Update

If the first number of the new version is higher than yours, read its [release notes](https://github.com/jameswyse/fleetfrog/releases) for what changes. Then change the number at the end of the hub's `image` in `compose.yaml` to match, such as `ghcr.io/jameswyse/fleetfrog-hub:3` for version 3.0.0.

In the folder with `compose.yaml`, run:

```sh
docker compose pull
docker compose up -d --wait
```

The hub saves a copy of the database before it changes how data is stored. PostgreSQL can temporarily need as much free space as the database already takes up. If it can't make a quick copy, the dashboard shows a message while you wait. Pages you left open load the new version by themselves, or when you next open another part of the dashboard. If you were in the middle of something, such as filling in a form, finish it first.

Then update the agents. Use the update button at the top of Fleet, or run `fleetfrog update` on each computer. FleetFrog can also [do it for you](fleet.md#update-an-agent).

If something goes wrong, you can [go back to the previous version](backups.md#go-back-to-the-previous-version).
