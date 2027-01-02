# Back up, restore and move

## Back up

This saves everything to one file: the database, the Library's files and the certificate your machines trust. The hub can keep running.

```sh
(umask 077 && docker compose exec -T hub fleetfrog-hub backup > fleetfrog.tar)
```

Wait for "Backup finished". If the command fails, delete the file, because it's incomplete.

Keep the file on another machine, with copies of `compose.yaml` and `.env`. It holds everyone's data and the key to every machine's connection, so keep it private.

### Automatic backups

A signed-in admin can set up a mounted folder, an S3-compatible bucket or both in **Settings › Backups**. Each destination gets its own copy and keeps its own history. They share a schedule, retention limits and encryption. The hub makes the copies separately, so they can capture slightly different moments. A failed folder backup doesn't stop the bucket backup.

After each successful backup, the hub removes older copies from that destination. **Latest** keeps the newest backups. **Daily**, **Weekly**, **Monthly** and **Yearly** keep the last backup from each of that many days, weeks, months or years. A copy can count towards several limits. Turning off a destination leaves its files in place. If you turn off both destinations, the hub remembers the schedule, limits and encryption setting for next time.

Keep the backup key, Compose files and `.env` somewhere else. Try [a restore](#restore) on a clean host occasionally. Checking a database dump doesn't load it into a database.

#### Mounted folder

Use a separate drive or NAS. A folder on the hub's disk won't survive a disk failure. The hub needs Linux and a filesystem that supports private permissions, hard links and flushing a directory to disk.

1. On the host, use `findmnt --mountpoint /mnt/nas` and check the source is the drive or share you expect. Stop if it isn't mounted. Replace `/mnt/nas` throughout with your mount point.
2. On that drive, create a new private directory owned by user 1000 with mode `0700`. Put a random UUID in a file called `.fleetfrog-volume` inside it. For example, run these commands as user 1000 on Linux, once, while the drive is mounted.

   ```sh
   (umask 077 && mkdir /mnt/nas/fleetfrog && cat /proc/sys/kernel/random/uuid > /mnt/nas/fleetfrog/.fleetfrog-volume)
   ```

3. Save this as `compose.backups.yaml` alongside `compose.yaml`.

   ```yaml
   services:
     hub:
       volumes:
         - type: bind
           source: /mnt/nas/fleetfrog
           target: /backups
           bind: { create_host_path: false }
   ```

4. Start the hub with `docker compose -f compose.yaml -f compose.backups.yaml up -d`. Keep using both files when you recreate the hub. Choose **Add folder** and compare the drive ID with `.fleetfrog-volume` before you save.

The hub checks the drive ID, filesystem and mount source. It never creates the marker. If the source is missing, Docker may refuse to start. Use `docker compose -f compose.yaml up -d` to run without the drive. Once it's mounted again, recreate the hub with both files and retry the folder backup. If a local drive's device name changes after a restart, check the drive on the host before choosing **Manage › Change drive**. A new mount source starts a separate history.

The hub flushes each folder backup to disk, reopens it, decrypts it if needed and checks the archive and database dump before giving it its final name. This checks the archive through the operating system, which can cache reads. It removes only copies it recorded for this drive and installation. Leave this directory exclusively for the hub. After an interruption, check any `.partial` directories for files moved during cleanup. Use the last successful backup for recovery.

#### Back up to a bucket automatically

The hub saves the first copy as soon as you add the bucket.

About once a week, the hub also downloads the backup it just made, decrypts it if it's encrypted, and reads all of it, including every row of the database. If it can't, it tells you, and deletes no older backups until one passes. Your storage provider may charge for the download. The check doesn't load the data into a database, so also try [a restore](#restore) on another machine now and then.

Use an access key that can read, write, list and delete objects in that bucket, and nothing in any other. On AWS, it also needs `s3:ListBucketMultipartUploads` and `s3:AbortMultipartUpload`. If several installations share a bucket, give each its own folder. If the bucket keeps old versions of files, as Backblaze B2 does by default, set it to delete them, or old backups go on taking up space.

On AWS, a lifecycle rule that moves files to Glacier Instant Retrieval after 35 days makes monthly and yearly backups cheaper. Don't use Glacier Flexible Retrieval or Deep Archive, because you'd have to wait hours before you could restore.

### Encrypt automatic backups

Without encryption, anyone who can read the backup files can read everyone's sessions, connect as any of your machines and use the keys for services you've connected, such as GitHub. To encrypt new backups before they leave the hub, choose **Encrypt backups** in **Settings › Backups**.

The hub shows you a key. Save it somewhere other than the hub, such as a password manager, before you turn encryption on. **If you lose both the hub and the key, nobody can open the backups.** While the hub is running, an admin can see the key again with **Show backup key**. The hub keeps its copy in its data folder, so losing that disk loses the copy too.

Encryption covers both automatic destinations. A file you make with `fleetfrog-hub backup` isn't encrypted, and it includes the key.

## Restore

These steps restore a backup into a new installation.

1. Put `compose.yaml`, `.env` and `fleetfrog.tar` in a new folder.

   If the original installation is on the same machine, stop it with `docker compose down`, then change the first line of the new `compose.yaml` to another name, such as `name: fleetfrog-restored`.

   If the Library is in a folder, change it to an empty one that user 1000 owns.

2. Restore the backup. A large database takes a while. If it's interrupted, run it again, and add `--replace` if it says the installation already has people.

   ```sh
   docker compose run --rm -T hub fleetfrog-hub restore < fleetfrog.tar
   ```

3. The command prints a list of the people, machines and clients that can connect. A backup can bring back ones you've removed and passwords you've changed. If it has, put `127.0.0.1:` before both ports in `compose.yaml` until you've fixed them, so only this machine can reach the hub.

4. Start the hub.

   ```sh
   docker compose up -d --wait
   ```

**Empty the repos trash** is off, so nothing is deleted before you've looked. Everyone has to sign in again. Your machines reconnect by themselves if the address they use hasn't changed.

The 30 days for items and versions in the Library's Trash start over. Restoring the hub leaves changes on your machines' disks in place.

### Restore from a mounted folder

Use a verified `.tar` file as `fleetfrog.tar` in the [restore steps](#restore). For `.tar.age`, use the [encrypted restore steps](#restore-an-encrypted-backup). The restored hub starts a new set of backups. It leaves earlier files alone. Reattach the original folder with both Compose files to resume backups there.

### Restore from a bucket

Download the newest file from the installation's folder in the bucket and use it as `fleetfrog.tar` in the steps above. To restore without saving it first, pipe it in, such as with the AWS CLI:

```sh
aws s3 cp --endpoint-url https://s3.example.com s3://<bucket>/<file> - | docker compose run --rm -T hub fleetfrog-hub restore
```

The new installation also backs up to that folder. It never deletes the backups that were there before the restore, so delete those yourself when you no longer need them.

### Restore an encrypted backup

A file that ends in `.age` is encrypted. Put its key in `FLEETFROG_BACKUP_KEY`, then follow the same [steps](#restore), with this as step 2. The first line waits for you to paste the key, and doesn't show it:

```sh
read -rs FLEETFROG_BACKUP_KEY && export FLEETFROG_BACKUP_KEY
docker compose run --rm -T --env FLEETFROG_BACKUP_KEY hub fleetfrog-hub restore < fleetfrog.tar.age
```

Give the key even if the installation already has it. The restore then refuses a file that isn't encrypted, in case someone swapped the one in the bucket.

If you've lost `compose.yaml` and `.env` too, run the first three commands in [Start the hub](install.md#1-start-the-hub) to make new ones, but don't start the hub yet.

You can also turn it back into an ordinary backup with [age](https://age-encryption.org) 1.3 or later and the key file you downloaded:

```sh
(umask 077 && age --decrypt --identity fleetfrog-backup-key.txt fleetfrog.tar.age > fleetfrog.tar)
```

### Restore over an existing installation

This deletes everything in the installation and replaces it with the backup.

```sh
docker compose stop hub
docker compose run --rm -T hub fleetfrog-hub restore --replace < fleetfrog.tar
```

Check the list it prints, as in step 3 of [Restore](#restore). Then start the hub:

```sh
docker compose up -d --wait
```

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
- **Sign-in provider**: add `https://<new address>/auth/oidc/callback` as a redirect URI.

When everything works, run `docker compose down --volumes` in the old folder to delete the old data.

## Go back to the previous version

If an [update](install.md#update) causes trouble, set the hub's `image` in `compose.yaml` to the version you used before, such as `ghcr.io/jameswyse/fleetfrog-hub:1.2.0`, and run `docker compose up -d --wait`.

If that version can't read the updated database, it won't start, and `docker compose logs hub` says so. Go back to the copy that the hub saved before the update. You lose everything saved since then. The hub also goes back to its earlier settings, so if they kept fewer backups in the bucket, first copy any you still need somewhere else. PostgreSQL needs about as much free disk space as the database already takes up.

```sh
docker compose stop hub
docker compose run --rm hub fleetfrog-hub undo-upgrade
docker compose up -d --wait
```

After `undo-upgrade`, everyone has to sign in again. As with a [restore](#restore), the 30 days for items and versions in the Library's Trash start over and changes on your machines' disks stay in place.

The hub keeps one copy, from the last update that changed the database. If the disk fills while the hub finishes saving that copy in the background, free some space and run `undo-upgrade` again. You only need to [restore a backup](#restore) if the hub's log says the update continued without a copy.

## Change the PostgreSQL version

PostgreSQL won't start with data from another major version. To change versions, stop the hub and back it up as in step 2 of [a move](#move-to-another-machine-or-address), using your current `compose.yaml`. Then [restore](#restore) into a new installation that uses the new version.

If you use your own database server, run PostgreSQL 18, because the backup commands use its tools.

## Rebuild the indexes when PostgreSQL's sorting rules change

PostgreSQL sorts text by rules that come from its operating system. When a newer PostgreSQL image brings different rules, the indexes built with the old ones can miss rows or let duplicates in. The hub shows a **Database indexes out of date** alert when that happens. To rebuild them, run this in the folder with `compose.yaml`:

```sh
docker compose stop hub
docker compose exec postgres psql -U fleetfrog -v ON_ERROR_STOP=1 -c 'reindex database fleetfrog' -c 'alter database fleetfrog refresh collation version'
docker compose up -d --wait
```

The alert ends by itself once the hub is back. If the rebuild stops with an error, the alert stays until it succeeds. If you use your own database server, run `psql` with the same options on the hub's database, with that database's name in place of `fleetfrog` in both statements.
