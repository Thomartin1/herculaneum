# Running Herculaneum for other people

One Node process and one data folder. **Run exactly one instance per data folder**: the database is SQLite, so there
is no second replica, and the disk must be persistent and local (not a network share).

## On your own machine, with Docker

```
docker compose up -d --build
docker compose exec app node src/admin.js add-user you@example.com "Your name"    # prints a password, once
```
Then open http://localhost:4180. Only this machine can reach it. Without Docker, see the README.

## On a server (any Linux machine with Docker)

1. Point a domain at the server and open ports 80 and 443.
2. `cp .env.example .env`, set `HERC_DOMAIN`, and at least one way to sign in (`HERC_PASSWORD=1`, a mail server,
   Google, Claude or OIDC). Set `ALLOWED_DOMAINS` if only your company should get in.
3. `docker compose -f compose.cloud.yaml up -d --build`

Caddy obtains and renews the certificate. From here on, add `-f compose.cloud.yaml` to every `docker compose` command.

### For public sign-up (several unrelated people or companies)

- `HERC_WORKSPACES=multi`, so that each person has a private workspace.
- `HERC_OPERATOR`, `HERC_CONTACT`, and have the drafts in `legal/` reviewed: they are not ready to publish as they are.
- A mail server (sign-in links) or Google. Without proof of the address there are no accounts.
- `HERC_METRICS_TOKEN`, and point a monitor at `https://<domain>/health` and `/metrics`.
- Read reports of public links (`admin reports`), or turn links off with `HERC_PUBLIC_LINKS=0`.
- Cloudflare Turnstile on the sign-up and sign-in forms: create a widget for your domain, then set `HERC_TURNSTILE_SITE_KEY` and `HERC_TURNSTILE_SECRET`. The server warns at start when it is missing.
- `HERC_MAX_ACCOUNTS` caps the accounts (0, the default, is no cap), and `HERC_NOTIFY` is the address that gets one mail per new account.
- The limits are per workspace; the cap above is the only limit on the number of accounts: watch the disk.

The alpha settings: `HERC_WORKSPACES=multi`, `HERC_MAX_DOCS=100`, `HERC_MAX_STORAGE_MB=200`, `HERC_MAX_WORKSPACES=2`, `HERC_MAX_ACCOUNTS=50`.
Review accounts with `admin users`; `admin suspend <email>` and `admin unsuspend <email>` stop and restore one; `admin deny <email>` erases it.

## Managed platforms

Anything that runs this Dockerfile as **one always-on instance with a persistent volume on `/data`** should work
(for example Fly.io, Render or Railway). None has been tried. Set `HERC_PUBLIC_URL`, and `HERC_TRUST_PROXY=1` when the
platform's proxy is the only way in. Platforms that scale to several instances or have no disk (Cloud Run, Lambda) do
not fit: they would need the engine rewritten for Postgres.

## Administration

```
docker compose exec app node src/admin.js            # lists the commands: accounts, reports, takedown, suspend, erase
```

## Backups and restore

A backup is a consistent copy taken while the server runs. It contains every document and the session secret: protect it.

```
docker compose exec app node src/admin.js backup /data/backups
docker compose cp app:/data/backups ./backups        # then send it somewhere that is not this server
```
Each backup is a full copy, as large as the database, and nothing deletes old ones. Schedule it (cron), keep a few,
and remove the older ones.

Restore (the data being replaced is moved aside inside `/data`, not deleted):
```
docker compose stop app
docker compose run --rm app node src/admin.js restore /data/backups/<folder> --yes
docker compose up -d
```
To restore onto a new server, first copy the folder in: `docker compose cp ./backups/<folder> app:/data/backups/`.
Try a restore before you need one.

## Upgrades

```
docker compose exec app node src/admin.js backup /data/backups
git pull
docker compose up -d --build
docker compose exec app node src/admin.js check       # every document replays to what is stored
```
The database upgrades itself at start and keeps a copy (`herculaneum.db.before-v<N>`, delete it once satisfied: it
takes as much space as the database). An older version refuses a newer database, so going back means restoring.

## Capacity

Measured on 22 December 2026 with the Docker image limited to 2 CPU cores and 2 GB, on 5,000 documents averaging
about 1.4 MB on disk (half with inline data, half with base64 images). One client machine, no network or TLS in between,
and a warm disk cache: expect slower on a small server.

| | 5,000 documents |
|---|---|
| Database | 6.9 GB |
| Memory | about 500 MB |
| Home page list | 31 ms |
| Open a 1 MB document | 8 ms, about 115 to 150 per second |
| Push a new version of a 1 MB document | 125 ms, about 8 per second |
| Search | 650 ms |
| Backup | 15 s |

**What gives first**

1. **Disk.** History is never erased. The table above was measured before embedded images were stored once. Since then
   (measured on 23 December on 1 MB pages, 200 new versions): a new page takes about 0.8 MB if it is mostly images and
   1 MB if it is mostly text and data; a new version that keeps its images adds about 0.005 MB, one that changes text in
   a data-heavy page about 0.16 MB, snapshots included. A version with a new image adds that image. Estimate for 5,000
   documents: about 4.5 GB, and 5 to 12 GB with 10 versions each, before backups.
2. **Search.** It reads every document a person can see, and the server does nothing else meanwhile. At 5,000 documents
   that is under 2 searches per second. A real search index is the next step if this matters.
3. **Writes**, then reads: everything runs on one core. Opening documents is not a concern for a few hundred people.

A starting size for a company: 2 vCPU, 4 GB of memory, 80 GB of SSD. Documents over about 5 MB are refused.
