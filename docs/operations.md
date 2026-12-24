# Operations

Run these in the folder that has your `compose.yaml`.

## Upgrade

Olanva is in alpha, so any upgrade can break something, and a database can't
go back to an older version. So it starts with a [backup](#back-up). Read what changed in the
[releases](https://github.com/y3owk1n/olanva/releases). Your marketers find what is new for them
under **What's new** in the account menu.

```sh
curl -fsSLO https://github.com/y3owk1n/olanva/releases/latest/download/compose.yaml
mkdir -p backups && docker compose run --rm backup
docker compose run --rm setup && docker compose up -d
```

`setup` changes the database while the version you have goes on collecting. It is all or nothing:
when it can't, it says why, nothing has changed, and what you have still runs. `up` restarts
everything on the new version, and collecting pauses for a few seconds. The site's tag and the server library send
again what they couldn't. If you call the API yourself, retry too.

`docker compose up -d` alone upgrades too, as it runs `setup` by itself. But it stops the version you have first,
so nothing is collected until the database is done, or at all if it can't be.

To choose a version, put `download/v0.2.0` in place of `latest/download`.

### Go back

An older version refuses a database that a newer one has changed. So going back means putting the backup
from before the upgrade in its place. **What the console was sent or told since is lost from it**, though the
events are still in the raw log. Get the `compose.yaml` of the version you were on, then:

```sh
docker compose down
docker volume rm olanva_postgres
docker compose up -d --wait postgres rustfs
docker compose run --rm setup
docker compose exec -T postgres pg_restore -U olanva -d olanva --clean --if-exists < backups/2026-12-24_03-00-00/olanva.dump
docker compose up -d
```

### From 0.2

Olanva no longer sends to a private address. If a webhook, a warehouse, a self-hosted tool or a site you connected is on the
same server or network, [name it in `.env`](#a-tool-on-your-own-network) before you upgrade.

### From 0.1.0

That was a clone, with its keys in `deploy/.env`. Back up that file and Postgres, then:

```sh
git fetch --tags && git checkout v0.2.0
cd deploy
docker compose run --rm setup && docker compose up -d
```

This once, the database restarts too, so collecting pauses for longer. Your `.env` still works, and the keys in it are
kept from then on. To leave the clone, move `.env` to a new folder and upgrade there as above.

## A tool on your own network

Whoever can connect a tool could otherwise point it at the database beside Olanva, or at a router or your
cloud's own keys. So nothing they type is reached at a private address, until you allow it in `.env`:

```sh
OLANVA_PRIVATE_HOSTS=n8n, 192.168.1.20, 10.8.0.0/24
```

Write a name as it is in the tool's address. `all` allows everything, for an install only you use. What
couldn't be sent is tried again for a day, so nothing is lost if you allow it by then.

## Back up

```sh
mkdir -p backups
docker compose run --rm backup
```

That puts a folder in `backups`, named by the time in UTC, with everything in it:

| In it         | What it is                                                               |
| ------------- | ------------------------------------------------------------------------ |
| `olanva.dump` | Postgres, which holds everything the console shows.                      |
| `rawlog`      | The raw log, which holds every event for as long as you keep it.         |
| `olanva.keys` | Its keys. Without them, the keys you saved for your tools can't be read. |

Nothing stops meanwhile. A file of the raw log that hasn't changed is shared with the backup before, so each takes room
only for what is new. The newest 7 are kept, or as many as `OLANVA_BACKUP_KEEP` says.

For one every night, add this to the server's `crontab -e`, with the folder your `compose.yaml` is in:

```sh
0 3 * * * cd /srv/olanva && docker compose run --rm -T backup >> backup.log 2>&1
```

**Copy them, and your `.env`, somewhere other than this server.** They hold personal data and the keys to it, so keep
them as safe as the server. If you use your own Postgres or S3, use its own backups.

## Restore

Onto a new install. Put your old `.env` and `backups` beside `compose.yaml`. **This replaces everything in its
database.**

```sh
which=2026-12-24_03-00-00
cat backups/$which/olanva.keys >> .env

docker compose up -d --wait postgres rustfs
docker compose run --rm setup
docker compose exec -T postgres pg_restore -U olanva -d olanva --clean --if-exists < backups/$which/olanva.dump
docker compose run --rm --no-deps backup restore $which
docker compose up -d
```

`setup` comes before the restore because it makes the database roles the backup
expects. Installed plugins come back on their own.

A restore also brings back anyone erased since the backup was taken. Run those
erasures again.

A `rawlog.tar.gz` from 0.2.1 or before goes back as [its own guide](https://github.com/y3owk1n/olanva/blob/v0.2.1/docs/operations.md#restore) says.

## Watch it

- **Alerts.** Under Health, set one for failed deliveries and one for the volume
  of your main conversion. They go to Slack or email.
- **The disk.** An instance admin is told on Home, and by email if it is set, when less than a tenth of the server's
  disk is left, or 20 GB on a big one. [What to do](#when-the-disk-fills).
- **From outside.** Check that the console's address answers, and run
  [`olanva doctor`](cli.md) on a schedule. It exits with 1 and names what
  stopped working.
- **Your own monitoring.** Set `OLANVA_METRICS_TOKEN`, and Prometheus or anything
  that reads its format can fetch `/metrics` from the console's address with
  that bearer token. Watch `olanva_events_oldest_seconds`. When it climbs, add a
  worker.
- **Health checks.** Each service answers `/healthz` when it runs and `/readyz` when
  it can work. Compose uses them already.
- **Logs.** `docker compose logs -f ingest api worker`. Each keeps its last 50 MB.
- **Events, live.** `docker compose run --rm setup cli tail`

## How much it takes

Measured on 2026-12-22 on a laptop that was busy with other things, with Postgres
held to 2 processors and 4 GB, one collector and one worker:

|                                       |                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------- |
| Events a second, sustained            | 1,000 with room to spare. About 2,500 at most.                         |
| From collected to sent                | Within 0.6 seconds for 95 in 100, at 1,000 a second                    |
| Collector's answer, at 1,000 a second | 20 ms typically, 30 to 80 ms for 95 in 100, 50 to 240 ms for 99 in 100 |
| A tool that takes 2 seconds to answer | Holds up only its own events                                           |
| Room in Postgres                      | About 6 GB for each million events kept, with what was sent            |

1,000 a second is far more than most need. 50 million events a month is 19 a
second on average.

Pages, with 5 million events and 500,000 people in one workspace, on 2026-12-23:

| Page                     | First time                     | For the next 5 minutes |
| ------------------------ | ------------------------------ | ---------------------- |
| Performance, 30 days     | 3 seconds                      | at once                |
| Performance, 90 days     | 6 seconds                      | at once                |
| Journeys, Companies      | 1 to 2 seconds                 | at once                |
| Landing pages, 30 days   | 1 second                       | at once                |
| What goes where, 30 days | 5 to 7 seconds                 | at once                |
| Everything else          | under 2 seconds, most far less |                        |

A small shop's pages open in well under half a second. To measure a machine of your
own, see [Development](development.md#measure-its-speed).

## When the disk fills

A full disk stops Postgres, and collecting with it. In the order to try:

1. Old versions of Olanva stay after an upgrade. `docker image prune -a` takes away every image nothing uses.
2. Keep fewer [backups](#back-up) on the server, or have them go to another disk with `OLANVA_BACKUP_DIR`.
3. Keep events for less time with `OLANVA_EVENT_RETENTION_DAYS` and `OLANVA_RAW_RETENTION_DAYS`. Postgres uses the room
   again but doesn't give it back to the disk, so do this before it is full.
4. Get a bigger disk.

A disk can also run out of files, called inodes, with room left. `df -i` shows how many are free. The raw log makes the
most, up to 2,880 a day for each busy source, so `OLANVA_RAW_RETENTION_DAYS` is the one to lower.

## Scale

The worker does most of the work, so start there:

```sh
docker compose up -d --scale worker=3
```

Workers share the queue through Postgres and need nothing else. They take a
workspace each, so more help when many clients are busy, not one. Give
Postgres memory next: set `OLANVA_DB_CACHE` to a quarter of the server's. `ingest` and
`api` can run as many copies as you like too, but each holds a port in this
Compose file, so put them behind a load balancer on a platform of your own.

## When it doesn't start

`docker compose ps -a` shows which part stopped, and `docker compose logs <part>` why.

| What you see                                                               | What to do                                                                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `address already in use` or `port is already allocated`, with 8080 or 8081 | Something else has that port. Pick others in `.env`, as below, and run `docker compose up -d` again.                                        |
| The same, with 80 or 443                                                   | Another web server runs here. Take `COMPOSE_PROFILES` out of `.env`, and [point that one at Olanva](install.md#with-a-proxy-of-your-own).   |
| `service "setup" didn't complete successfully`                             | `docker compose logs setup` ends with the reason and what to change.                                                                        |
| The browser can't reach it, or warns about the certificate                 | See `docker compose logs https`. The address has to point at this server, with ports 80 and 443 open to everyone. It tries again by itself. |
| Every page is blank, on 0.2.0                                              | Take the slash off the end of `OLANVA_PUBLIC_URL`, then `docker compose up -d --force-recreate`. Later versions take it with or without.    |
| You lost the link to the first account                                     | `docker compose run --rm setup` says it again, until an account exists.                                                                     |

Other ports, for a copy on your own machine:

```sh
OLANVA_PUBLIC_URL=http://localhost:9081
OLANVA_API_PORT=127.0.0.1:9081
OLANVA_COLLECTOR_URL=http://localhost:9080
OLANVA_INGEST_PORT=127.0.0.1:9080
```

## When something is wrong

| What you see                             | What to do                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No events arrive                         | Open the site and look for a request to `/_e/v1/batch`. No request means the tag is missing, or the visitor hasn't answered the consent banner. A 404 means the path isn't forwarded. |
| Signing in fails with the right password | Open the console at exactly `OLANVA_PUBLIC_URL`.                                                                                                                                      |
| Every visitor has the same address       | Set `OLANVA_TRUSTED_PROXIES`.                                                                                                                                                         |
| A tool shows as stopped                  | Open it under Tools for the reason. Its events wait for up to a day.                                                                                                                  |
| Deliveries failed while a tool was down  | They retry for a day. After that, send them again with `replay --destination <name> --dead` ([command line](cli.md)).                                                                 |
| Saved keys can't be read                 | `OLANVA_SECRET_KEY` changed. Put the old one back, or paste each key again.                                                                                                           |

## Security

- Keep the console's port off the internet except through HTTPS.
- Saved keys are encrypted, and the console only ever shows their last four
  characters.
- Nothing typed in the console reaches [your own network](#a-tool-on-your-own-network) until you allow it.
- A plugin can only do what an admin allows it, and an update that wants more
  asks again. Read [what it can still do](../SECURITY.md) before you allow one.
- Ask everyone for [a second step](accounts.md#a-second-step).
- Workspaces are kept apart in the database, not only in the console.
- Set `OLANVA_SOURCE_LIMIT` if you collect for many clients, so one broken site
  can't slow the rest.
- Found a hole? [Report it in private](../SECURITY.md).
