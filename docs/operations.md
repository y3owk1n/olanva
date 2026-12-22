# Operations

Run these in `deploy/`.

## Upgrade

Fluxwren is in alpha, so any upgrade can break something, and a database can't
go back to an older version. [Back up](#back-up) first, and read what changed.

```sh
git fetch
git log --oneline HEAD..origin/main
git pull
docker compose up -d --build
```

`setup` updates the database before the new version starts. To go back, check
out the commit you were on and restore the backup you took before upgrading.

## Back up

Three things matter:

1. **`.env`.** Without `FW_SECRET_KEY`, the saved keys in a backup can't be read.
2. **Postgres**, which holds everything the console shows.
3. **The raw log**, which holds every event for as long as you keep it.

```sh
docker compose exec -T postgres pg_dump -U fluxwren -Fc fluxwren > fluxwren.dump

docker compose stop rustfs
docker run --rm -v fluxwren_rustfs:/data -v "$PWD":/backup alpine \
  tar czf /backup/rawlog.tar.gz -C /data .
docker compose start rustfs
```

Events are still collected while storage is stopped. They wait in Postgres and
are written to the raw log after. Keep the files somewhere other than this
server. They hold personal data.

## Restore

Onto a new install with the same `.env`. **This replaces everything in it.**

```sh
docker compose up -d --build --wait postgres rustfs
docker compose run --rm setup

docker compose stop rustfs
docker run --rm -v fluxwren_rustfs:/data -v "$PWD":/backup alpine \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/rawlog.tar.gz -C /data'

docker compose exec -T postgres pg_restore -U fluxwren -d fluxwren --clean --if-exists < fluxwren.dump
docker compose up -d
```

`setup` comes before the restore because it makes the database roles the backup
expects. Installed plugins come back on their own.

A restore also brings back anyone erased since the backup was taken. Run those
erasures again.

## Watch it

- **Alerts.** Under Health, set one for failed deliveries and one for the volume
  of your main conversion. They go to Slack or email.
- **From outside.** Check that the console's address answers, and run
  [`fluxwren doctor`](cli.md) on a schedule. It exits with 1 and names what
  stopped working.
- **Logs.** `docker compose logs -f ingest api worker`
- **Events, live.** `docker compose run --rm setup cli tail`

## Scale

The worker does most of the work, so start there:

```sh
docker compose up -d --scale worker=3
```

Workers share the queue through Postgres and need nothing else. `ingest` and
`api` can run as many copies as you like too, but each holds a port in this
Compose file, so put them behind a load balancer on a platform of your own.

## When something is wrong

| What you see | What to do |
| --- | --- |
| No events arrive | Open the site and look for a request to `/_e/v1/batch`. No request means the tag is missing, or the visitor hasn't answered the consent banner. A 404 means the path isn't forwarded. |
| Signing in fails with the right password | Open the console at exactly `FW_PUBLIC_URL`. |
| Every visitor has the same address | Set `FW_TRUSTED_PROXIES`. |
| A tool shows as stopped | Open it under Tools for the reason. Its events wait for up to a day. |
| Deliveries failed while a tool was down | They retry for a day. After that, send them again with `replay --destination <name> --dead` ([command line](cli.md)). |
| Saved keys can't be read | `FW_SECRET_KEY` changed. Put the old one back, or paste each key again. |

## Security

- Keep the console's port off the internet except through HTTPS.
- Saved keys are encrypted, and the console only ever shows their last four
  characters.
- A plugin runs with full access to every workspace. Install only ones you
  trust.
- Workspaces are kept apart in the database, not only in the console.
- Found a hole? [Report it in private](../SECURITY.md).
