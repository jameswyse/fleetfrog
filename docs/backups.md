# Back up, restore and move

## Back up

This saves everything to one file: the database, the Library's files and the certificate your machines trust. The hub can keep running.

```sh
(umask 077 && docker compose exec -T hub fleetfrog-hub backup > fleetfrog.tar)
```

Wait for "Backup finished". If the command fails, delete the file, because it's incomplete.

Keep the file on another machine, with copies of `compose.yaml` and `.env`. It holds everyone's data and the key to every machine's connection, so keep it private.

## Restore

These steps restore a backup into a new installation.

1. Put `compose.yaml`, `.env` and `fleetfrog.tar` in a new folder.

   If the original installation is on the same machine, stop it with `docker compose down`, then change the first line of the new `compose.yaml` to another name, such as `name: fleetfrog-restored`.

   If the Library is in a folder, change it to an empty one that user 1000 owns.

2. Restore the backup. A large database takes a while. If it's interrupted, run it again, and add `--replace` if it says the installation already has people.

   ```sh
   docker compose run --rm -T hub fleetfrog-hub restore < fleetfrog.tar
   ```

3. The command ends with a list of the people, machines and clients that can connect. Check it for any you've removed or restricted since the backup, and for old passwords that work again. If you find one, [fix it before others can reach the hub](#remove-access-that-a-backup-brings-back).

4. Start the hub.

   ```sh
   docker compose up -d --wait
   ```

Everyone has to sign in again. Your machines reconnect by themselves if the address they use hasn't changed.

Sessions you deleted after the backup can come back, so delete them again.

### Restore over an existing installation

This deletes everything in the installation and replaces it with the backup.

```sh
docker compose stop hub
docker compose run --rm -T hub fleetfrog-hub restore --replace < fleetfrog.tar
```

Check the list it prints, as in step 3 of [Restore](#restore), then start the hub:

```sh
docker compose up -d --wait
```

### Remove access that a backup brings back

A backup can bring back people, machines and clients you've since removed, access you've since restricted, and old passwords. To fix that before anyone can use them:

1. Before you start the hub, change its ports in `compose.yaml` to `127.0.0.1:17420:7420` and `127.0.0.1:17421:7421`, so only that machine can reach it.
2. Start the hub and open `http://127.0.0.1:17420`. From another computer, run `ssh -L 17420:127.0.0.1:17420 <hub machine>` first.
3. Remove people and change passwords in **Settings › Authentication › Users**, and remove machines in **Fleet**. Only the person who connected a client can remove or restrict it, in **Settings › Clients**. If one of theirs is on the list, have them do it through the tunnel in step 2, or tell them it works again until they do.
4. Change the ports back and run `docker compose up -d --wait`.

If you can only sign in through a provider, add `http://127.0.0.1:17420/auth/oidc/callback` there as a redirect URI until you've finished.

### Restore only the Library's files

```sh
docker compose stop hub
docker compose run --rm -T hub tar --extract --directory=/data/library .fleetfrog-library items < fleetfrog.tar
docker compose up -d --wait
```

Items saved after the backup stay listed, without their files. If you have no backup, start again with an empty Library:

```sh
docker compose stop hub
docker compose run --rm hub fleetfrog-hub empty-library
docker compose up -d --wait
```

## Move to another machine or address

1. On the new machine, make a folder with copies of `compose.yaml` and `.env`. If the dashboard's address will change, [set up its proxy](hosting.md#serve-it-over-https). If the address agents use will change, update `FLEETFROG_AGENT_URL` in the new `.env`. If the Library is in a folder, make an empty one that user 1000 owns.

2. On the old machine, stop the hub, back it up and remove its containers. Don't start it again, because machines would trust both hubs.

   ```sh
   docker compose stop hub
   (umask 077 && docker compose run --rm -T hub fleetfrog-hub backup > fleetfrog.tar)
   docker compose down
   ```

3. Copy `fleetfrog.tar` to the new folder and [restore it](#restore).

If the addresses are the same, point the DNS record at the new machine and you're done. Otherwise:

- **Machines**: if the address agents use has changed, open each machine in **Fleet**, choose **Pair again** in its settings and run the command on that machine. It keeps its name, settings and history.
- **Agents over MCP**: change the address in each client and sign in again. [Tokens](mcp.md#use-a-token-instead) keep working.
- **Sign-in provider**: add `https://<new address>/auth/oidc/callback` as a redirect URI. If the provider gives people a different ID for each address, called a pairwise subject identifier, make it keep the same IDs.

When everything works, run `docker compose down --volumes` in the old folder to delete the old data.

## Go back to the previous version

If an [update](install.md#update) causes trouble, set the hub's `image` in `compose.yaml` to the version you used before, such as `ghcr.io/jameswyse/fleetfrog-hub:1.2.0`, and run `docker compose up -d --wait`.

If that version can't read the updated database, it won't start, and `docker compose logs hub` says so. Go back to the copy that the hub saved before the update. You lose everything saved since then.

```sh
docker compose stop hub
docker compose run --rm hub fleetfrog-hub undo-upgrade
docker compose up -d --wait
```

The hub keeps one copy, from the last update that changed the database. If there wasn't enough disk space for it, the hub's log says so, and you need to [restore a backup](#restore) instead.

## Change the PostgreSQL version

PostgreSQL won't start with data from another major version. To change versions, stop the hub and back it up as in step 2 of [a move](#move-to-another-machine-or-address), using your current `compose.yaml`. Then [restore](#restore) into a new installation that uses the new version.

If you use your own database server, run PostgreSQL 18, because the backup commands use its tools.
