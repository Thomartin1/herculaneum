# Running Herculaneum for other people

One Node process and one data folder. **Run exactly one instance per data folder**: the database is SQLite, so there
is no second replica, and the disk must be persistent and local (not a network share).

## On your own machine, with Docker

```
docker compose up -d --build
docker compose exec app node src/admin.js add-user you@example.com "Your name"    # prints a password, once (needs HERC_PASSWORD=1)
```
Then open http://localhost:4180. Only this machine can reach it. Without Docker, see [Development](development.md).

## On a server (any Linux machine with Docker)

1. Point a domain at the server and open ports 80 and 443 (TCP, and UDP 443 for HTTP/3). Caddy runs on the machine's own network, so a firewall on the server itself (ufw, for example) filters it too: without UDP 443 open there, browsers fall back to HTTP/2. With ufw, keep the rule that lets your SSH session in before turning it on; `sudo ufw allow 80/tcp`, `sudo ufw allow 443/tcp` and `sudo ufw allow 443/udp` add each rule for IPv4 and IPv6. To check HTTP/3, load the site twice in one Chrome window with the developer tools' Network panel open and its Protocol column shown: the first load learns from Caddy's `Alt-Svc` header that HTTP/3 is offered and says `h2`, the second says `h3`.
2. `cp .env.example .env`, set `HERC_DOMAIN`, and at least one way to sign in (`HERC_PASSWORD=1`, a mail server,
   Google, Claude or OIDC). Set `ALLOWED_DOMAINS` if only your company should get in.
3. `docker compose -f compose.cloud.yaml up -d --build`

Caddy obtains and renews the certificate. From here on, add `-f compose.cloud.yaml` to every `docker compose` command.

### The www host

If the domain's `www` name has a DNS record pointing at the server, set `HERC_WWW_HOST` in `.env` to that name, without `https://`. Caddy then gives it its own certificate and answers every request on it with a permanent redirect to `HERC_DOMAIN`. Leave `HERC_WWW_HOST` empty when there is no such record: without the setting, Caddy serves only the main address, and a `www` record left without it shows a certificate error in the browser. The name lives only in `.env`, never in a tracked file. After a change, check from outside that `https://<www name>/` gives a valid certificate and redirects to the main address.

### A second domain for the documents' frames

Firefox gives a frame its own process only when the frame is on another site than the page that holds it. Use a second registrable domain (for example `frames.example`; a subdomain of `HERC_DOMAIN` is the same site and is refused). Point an `A` and an `AAAA` record at the server, and set `HERC_FRAME_DOMAIN=frames.example` in `.env`, without `https://`. Recreate the containers (`docker compose -f compose.cloud.yaml up -d`): Caddy then gets the second site with its own certificate, proxied to the same app, and the app

- loads each document's frame from `https://<frame domain>/frame/<id>` (and `/s/<token>/frame` for a read-only link) with a frame token that the viewer asks the app for: five minutes, one document, one view, one reader. The key that signs it is made on first use in the data folder (`frame-key`, readable by the app only; deleting it only ends the tokens in use, and a new key is made);
- answers on the frame domain only frames and the script runner (`/assets/runner.js`, the one public asset, served there itself so its versioned address and cache stay intact), and sends every other path to `HERC_DOMAIN`; it serves no frame on `HERC_DOMAIN` any more;
- sets `frame-ancestors https://<HERC_DOMAIN>` on frames and `frame-src https://<frame domain>` on its pages.

The frame domain sends no mail, so its DNS says so (records at the registrar):

| Name | Type | Value |
|---|---|---|
| `frames.example` | `A` and `AAAA` | the server's addresses, as for `HERC_DOMAIN` |
| `frames.example` | `MX` | `0 .` (a null MX, RFC 7505: no mail is accepted) |
| `frames.example` | `TXT` | `v=spf1 -all` |
| `_dmarc.frames.example` | `TXT` | `v=DMARC1; p=reject` |

Turn DNSSEC on for the domain at the registrar (recommended): a frame address that resolves to an attacker's server would serve a page under the app's frame policy, and signed records close that. A `.app` suffix is on the browsers' HTTPS-only list, so the frames are never served over plain HTTP.

Check from outside: `curl -sI https://<frame domain>/health` answers a redirect to `HERC_DOMAIN`; `curl -sI -H 'Sec-Fetch-Dest: iframe' https://<frame domain>/frame/x` answers 404 (no token); open a document and read its frame's address in the browser's tools. The frame domain needs the same ports as the main address (80 and 443, TCP and UDP). Leave `HERC_FRAME_DOMAIN` empty to keep the frames on the main address.

### Mail authentication (SPF, DKIM, DMARC)

Sign-in links and backup alerts are sent from the domain, so the domain's DNS must say which senders are allowed to use it:

- **SPF:** a TXT record at the domain naming the mail host, and ending in `-all`. It lists the servers allowed to send for the domain. SPF checks the envelope sender and fails on forwarded mail, so DKIM is needed as well.
- **DKIM:** the mail host signs each message with a key whose public half is a TXT record under the selector the host names. Check that the host publishes it and that its mail passes DKIM.
- **DMARC:** a TXT record at `_dmarc.<domain>`. Its policy (`p=`) says what receivers do with mail that fails alignment; `rua=` names the address that receives the daily aggregate reports.

The alpha's record started at `p=none` (report only: receivers report on mail that fails but do not act on it), with `rua=mailto:no-reply@<domain>` from 28 Dec 2026, so the daily reports went to that mailbox. On 29 Dec 2026 it moved to `p=quarantine` with `rua=mailto:dmarc@<domain>`, an address at the domain that forwards to the same mailbox, and was read back from outside. That move rested on one day of reports, from one receiver, in which every message from the domain passed SPF and DKIM, both aligned: short of the week asked for below. Use an address at the domain: most receivers ignore a `rua` address at another domain unless that domain publishes a record `<domain>._report._dmarc.<other domain>` that accepts the reports. After at least a week of reports at that address, read them: sign-in mail and backup alerts must pass SPF and DKIM, both aligned with the domain. Only then is the record changed to `p=quarantine` and read back from outside. `p=reject` is planned for mid-February 2027, after a full week of reports on the same condition. Reports are XML from the receivers; read them for the sending sources with a failing `dkim` or `spf` result that are not the server's own mail, before changing the policy.

Read the record from outside with `dig +short TXT _dmarc.<domain>`, and check SPF and DKIM the same way. A change to any of them is a DNS change, made by the person who runs the domain, and the record is read back after it.

Caddy runs on the machine's own network (`network_mode: host`) and the app is published on `127.0.0.1:4180` only. Behind Docker's port forwarding, every IPv6 visitor reached the app as the bridge's gateway address, so all of them shared each per-address limit. The server counts an IPv6 visitor under its /64; IPv4 is counted per address. After a deploy, check that two IPv6 addresses of one /64 share a limit and that a visitor's address on a session is theirs, not `172.x.0.1`.

The proxy's configuration comes from `deploy/caddy-config.sh`. Its `request_body` limit on the main address is 8 MB, above the app's own 5 MB limit, on purpose: a body between the two reaches the app, which answers 413 with its message ("body too large: the limit is 5 MB") while the rest of the body is thrown away, instead of the proxy answering with a bare 413 or a 502. Keep the proxy limit above 5 MB if you change either. The running proxy only picks up a change to that script when it is recreated: `docker compose -f compose.cloud.yaml up -d --force-recreate caddy`. After a deploy, send a 6 MB body to `POST /api/docs/upload` with the upload API (the home page refuses such a file before sending it) and check that the answer is 413 with that message.

The alpha server runs in a data centre in Paris, France, in the EU zone read from the instance's metadata on 27 Dec 2026, so the privacy page's "the server is in France" holds for it.

### For public sign-up (several unrelated people or companies)

- `HERC_WORKSPACES=multi`, so that each person has a private workspace.
- `HERC_OPERATOR`, `HERC_CONTACT`, `HERC_ADDRESS`, `HERC_PHONE`, `HERC_REGISTRATION` (register court and number, and VAT number; unset when there are none), `HERC_DIRECTOR` (for a company, the person who represents it; unset for an individual), `HERC_HOST` (hosting provider and its address) and `HERC_MAIL_PROVIDER`: they fill the terms, privacy page and legal notice (`/legal`). The texts in `legal/` are complete drafts for an operator established in Berlin, Germany: the legal notice is an Impressum under section 5 of the German DDG, the terms choose German law and the courts of Berlin, and the privacy page names the Berlin data protection authority and says the server is in France. They are not legal advice: have a lawyer review them before opening to the public.
- A new version of the terms (`TERMS_VERSION` in `src/settings.js`, shared by the terms and the privacy page) is announced by email, as the terms say. Write what it changed in `legal/changes/<version>.txt` in the same change. Once the release runs, `docker compose exec app node src/admin.js terms-notice` shows how many accounts accepted an earlier version, their addresses and the exact mail, and sends nothing; add `--send` to email each of them once, with what changed and the links to the terms and the privacy page (it needs `HERC_PUBLIC_URL` and the mail server). Each account emailed is recorded, so running it again after a failed mail reaches only those left. Accounts that have accepted no version yet are not emailed: they accept the current one at their next sign-in.
- `HERC_SECURITY_CONTACT` (a `mailto:` or `https:` address; the server refuses to start on any other value): with it set, the server answers `/.well-known/security.txt` under RFC 9116 with `Contact`, `Expires`, `Preferred-Languages` and `Canonical` (built from `HERC_DOMAIN`). `Expires` is worked out at each request, 90 days ahead, so the file never needs renewing. With it empty the path redirects to sign-in as any unknown page does. Check it from outside with `curl -i https://<your domain>/.well-known/security.txt`.
- A mail server or Google. Without proof of the address there are no accounts. With a mail server every email account has a password, chosen on the page the emailed link opens (30 minutes, once); the link alone never signs anyone in. `HERC_PASSWORD=1` there only turns on the admin commands `add-user` and `reset-password`; without it they refuse, and on a server without mail it is how whoever runs the server makes the accounts (or run them once with `docker compose exec -e HERC_PASSWORD=1 app node src/admin.js ...`).
- Password hashing is Argon2id (`node:crypto`, Node 24.7 or later; the image runs Node 26). It starts at 19 MiB and 2 passes. Time it on the server itself, then raise `HERC_ARGON2_MEMORY_KIB` or `HERC_ARGON2_PASSES` in `.env` until it takes about 100 ms: `docker compose exec app node src/admin.js argon2-time`. Raising it never locks anyone out; hashes are rewritten at the next sign-in. The alpha server was timed on 28 Dec 2026 and runs at 32 MiB and 3 passes (`HERC_ARGON2_MEMORY_KIB=32768`, `HERC_ARGON2_PASSES=3`), about 111 ms per hash.
- Existing accounts that have no password choose one by asking for a link at `/login` ("No password yet, or forgot it?"); their open sessions keep working until then. `admin users` shows who has one. To end every session of someone suspected of a mailbox takeover, `admin reset-password` (needs `HERC_PASSWORD=1`, see above) or have them choose a new password through the link.
- Personal tokens ([Using Herculaneum](using.md), Sign-in and access): the first start of this version ends every terminal and agent sign-in made before it (they ran as sessions); each person runs `pherc login` again. Tokens are rows in `auth.db`: only the SHA-256 of a secret, its last four characters, dates, and the last caller address, so a backup holds no usable secret. `admin reset-password`, `suspend`, `deny` and `erase-user` end a person's tokens along with their sessions; a person revokes their own under Account.
- `HERC_METRICS_TOKEN`, and point a monitor at `https://<domain>/health` and `/metrics` (the repository's own outside check is under Monitoring). Outside `/api/auth/`, every address that answers GET answers HEAD with the same status and headers and no body, so a monitor may use either.
- Reports of a page (the Report link on every document and share page) are mailed to `HERC_NOTIFY` and listed by `admin reports`; `admin takedown <doc> <reason>` also emails the owners the reason and how to contest it. Read the reports, or turn links off with `HERC_PUBLIC_LINKS=0`.
- Cloudflare Turnstile on the sign-up and sign-in forms: create a widget for your domain, then set `HERC_TURNSTILE_SITE_KEY` and `HERC_TURNSTILE_SECRET`. The server warns at start when it is missing.
- `HERC_MAX_ACCOUNTS` caps the accounts (0, the default, is no cap), and `HERC_NOTIFY` is the address that gets one mail per new account.
- The limits are per workspace; the cap above is the only limit on the number of accounts: watch the disk.

The alpha settings: `HERC_WORKSPACES=multi`, `HERC_MAX_DOCS=100`, `HERC_MAX_STORAGE_MB=200`, `HERC_MAX_WORKSPACES=2`, `HERC_MAX_ACCOUNTS=50`.
Review accounts with `admin users`; `admin suspend <email>` and `admin unsuspend <email>` stop and restore one; `admin deny <email>` erases it.

### The alpha's hosting

- **Server:** a virtual server (Ubuntu LTS) with one 10 GB volume for the data folder, set up as in this guide. The privacy page says the server is in France: create it in a French region.
- **Mail:** a mailbox at the domain's mail host, sent through `SMTP_URL` (an `smtps://` address with its password, kept in `.env` only). Set `HERC_MAIL_PROVIDER` to the same provider name. `MAIL_REPLY_TO` (optional) names an address a person reads: the mail sent from `MAIL_FROM` then carries it as Reply-To; empty adds none, and takedown mails keep `HERC_CONTACT` as their Reply-To. The backup and update alerts of `deploy/herc-mail.py` go to the operator and carry none.
- **Backups:** copies go to an EU storage bucket, never to the server itself. Each night `deploy/herc-backup.sh` encrypts the copy with age and uploads it (see Backups and restore); the manual copy under Backups and restore is what you use to restore by hand.

### Mail addresses

Give each job its own address (a contact, support, security reports, abuse reports, postmaster, alerts, DMARC reports) rather than the operator's personal one. Good practice:

- **One inbox the operator owns.** Put the role addresses on one mailbox the operator signs in to with a password only they hold, as aliases. The people who write in keep the same address when the operator changes how mail is read. Keep a second account for the app's sending address, whose password is kept on the server.
- **No catch-all.** A catch-all takes every misspelling and spam sent to the domain; only the names in use receive mail.
- **Filter the automated mail.** Alerts (`HERC_NOTIFY`) and DMARC reports go to their own folders, so they do not hide mail from people.
- **Reply-To, not From.** The app sends from the no-reply address; `MAIL_REPLY_TO` sets a Reply-To that a person reads, so replies reach the operator. Takedown mails keep `HERC_CONTACT` as their Reply-To.
- **Check the hosting plan.** Mail accounts included with a hosting plan end when that plan ends. Find which service holds the mailbox before cancelling anything.
- **DMARC reports to a dedicated address** named in the record's `rua`, read by the operator or a folder, never a personal inbox.
- **Protect what controls the mail.** Turn on two-factor sign-in for the mail provider's account: whoever holds it can reset every mailbox password and the DNS. Turn on two-factor for each mailbox where the provider offers it, and give each mailbox a long, unique password.
- **Set the addresses in the server's settings.** `HERC_CONTACT` fills the terms, privacy and legal pages; `HERC_NOTIFY` receives alerts; `HERC_SECURITY_CONTACT` is the security contact in `/.well-known/security.txt`. Recreate the app container after changing any of them.

## Managed platforms

The Dockerfile has a build stage that compiles the React pages and the script runner (`npm run build`, which needs the development dependencies); the running image keeps only `dist/` and the production dependencies.

Anything that runs this Dockerfile as **one always-on instance with a persistent volume on `/data`** should work
(for example Fly.io, Render or Railway). None has been tried. Set `HERC_PUBLIC_URL`, and `HERC_TRUST_PROXY=1` when the
platform's proxy is the only way in. Platforms that scale to several instances or have no disk (Cloud Run, Lambda) do
not fit: they would need the engine rewritten for Postgres.

## Sign-in and access settings

Sign-in uses [Better Auth](https://better-auth.com) (`src/auth.js`). Settings are listed in `.env.example`.

- **On your own machine** nothing needs configuring: sign in with any email, no password. The server then refuses to listen anywhere but loopback. The first person to sign in takes over the documents pushed earlier from the terminal. Do not put a proxy in front of this mode.
- **For others**: configure one or more of a mail server (email and password), passwords made by whoever runs the server (`HERC_PASSWORD=1`, for a server without mail), Google, Claude, or a company provider (OIDC). Local mode is then off. Every account has a proven address: confirmed by the provider, by the emailed link, or typed by whoever runs the server (`src/admin.js add-user`). `ALLOWED_DOMAINS` limits who may enter.

- **Password rules.** 15 to 128 characters, any characters, no forced changes, refused when in a known breach. Stored as Argon2id (`node:crypto`, `src/passwords.js`): at least 19 MiB and 2 passes, raised with `HERC_ARGON2_MEMORY_KIB` and `HERC_ARGON2_PASSES` (`admin argon2-time` times the setting on the server that will run it; aim near 100 ms). Hashes made before (scrypt) still verify and are rewritten at the next sign-in. Ten failed sign-ins for one address in 15 minutes pause that address for 15 minutes, whether or not it has an account, kept in `auth.db` so a restart does not clear it; the limit per caller address and Turnstile stay.
- **Open sign-up (alpha):** with a mail server, no `ALLOWED_DOMAINS` and `HERC_WORKSPACES=multi`, anyone who opens the emailed link and chooses a password gets an account. A signed-out visitor at `/` sees a public front page (what Herculaneum is, the sign-up form, links to terms, privacy and the legal notice at `/legal`); it is the only page search engines may index. The sign-up and sign-in forms carry Cloudflare Turnstile (`HERC_TURNSTILE_SITE_KEY`, `HERC_TURNSTILE_SECRET`). Emailed links, new accounts, document creation and uploaded text are limited per caller address and per account; `HERC_MAX_ACCOUNTS` caps the accounts and `HERC_NOTIFY` gets one mail per new account. The first sign-in records the version of the terms accepted, and `admin terms-notice --send` emails each account that accepted an earlier version, once, what the new version changed (`legal/changes/<version>.txt`) and the link to the terms; without `--send` it shows who and the mail and sends nothing.  The operator reviews accounts with `admin users`, `admin suspend <email>`, `admin unsuspend <email>` and `admin deny <email>` (erases the account); a suspended person is refused on every page, API route, bearer token and device-flow step, and their share links stop answering.
- **Breached passwords** chosen on the link page or under Account are refused (Have I Been Pwned, which receives only the first five characters of the hash). Passwords made by `admin add-user` and `reset-password` are generated and not checked. This applies on every server with passwords; when api.pwnedpasswords.com cannot be reached new passwords are refused, and `HERC_PWNED=0` turns the check off for a server without outbound access.

Accounts and sessions are in `.herculaneum/auth.db`, documents in `.herculaneum/herculaneum.db`: back up with `node src/admin.js backup <folder>`.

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
Each backup is a full copy, as large as the database, and nothing deletes old ones (on the alpha server the nightly run is the exception, see below). Schedule it (cron), keep 7 daily and
4 weekly copies (the privacy page promises 5 weeks), and remove the older ones.

The alpha server runs `deploy/herc-backup.sh` every night (`deploy/herc-backup.timer`, installed as `/usr/local/sbin/herc-backup.sh`).
It takes the backup inside the app container, encrypts it with age using the public key only (`/etc/herc-backup/age.pub`), uploads it to an off-site object store in the EU and keeps 7 daily and 4 weekly copies. The private key is kept outside the server and is not on it: after the restore test with documents the server's copy was deleted. The store's name and
the rclone settings live in `/etc/herc-backup/target` and `/etc/herc-backup/rclone.conf` on the server, never in the repository.
A failed run mails `HERC_NOTIFY` and deletes its clear-text copies. Run it by hand with `sudo systemctl start herc-backup.service`.
The run also empties `/data/backups` in the app container before it starts, so copy a manual backup out of it at once, and copy a restore folder in just before restoring.

The server must reach the mail host on port 465 or 587: link mail, password notices and backup alerts all need it. Some hosting providers block these ports by default; open them in the server's firewall or security group (for example "Enable SMTP" on the default group) before relying on mail.

Restore (the data being replaced is moved aside inside `/data`, not deleted):
```
docker compose stop app
docker compose run --rm app node src/admin.js restore /data/backups/<folder> --yes
docker compose up -d
```
To restore onto a new server, first copy the folder in: `docker compose cp ./backups/<folder> app:/data/backups/`. On the alpha server, copy it in just before the restore: the nightly run empties `/data/backups`.
Try a restore before you need one.

To restore a nightly copy on the alpha server, the private key must be brought in for that run and removed afterwards:
```
. /etc/herc-backup/target
rclone --config /etc/herc-backup/rclone.conf copyto "$REMOTE/daily/<stamp>.tar.gz.age" /var/backups/restore/copy.tar.gz.age
# bring the private key in from the copy kept outside the server, as /var/backups/restore/age.key (mode 600)
age -d -i /var/backups/restore/age.key /var/backups/restore/copy.tar.gz.age | tar -xzf - -C /var/backups/restore
# then copy the unpacked folder in and restore as above
rm -rf /var/backups/restore
```
Use the `<stamp>` of the copy you want from `rclone --config /etc/herc-backup/rclone.conf lsf "$REMOTE/daily/"` (after `. /etc/herc-backup/target`). Remove the key file and the unpacked copy as soon as the restore is done.

## Upgrades

Changes reach `main` of the public repository by pull request (see [Development](development.md), "Changes and their merge"). A merge does not deploy. A server follows releases: tags `vX.Y.Z` that the repository owner approves (see [Development](development.md), "Releases"), built into an image by `.github/workflows/release.yml`. Anyone who hosts it themselves can ignore this and build from a checkout, as under "Upgrading by hand" below.

### Automatic updates from signed releases

`deploy/herc-update.sh` runs every 5 minutes (`herc-update.timer`). It holds no GitHub credential: it reads the release list and the image from the public registry. If a tag newer than the running version exists, it:

1. verifies the image's build attestation with cosign (3.x) against GitHub's token issuer: the signer must be this repository's `release.yml` at the ref of that very tag, so an image from another tag, workflow or repository is refused;
2. runs the nightly backup (`herc-backup.sh`);
3. pulls the image by digest, writes it as `HERC_IMAGE` in `.env` and restarts the app with `compose.cloud.yaml`;
4. checks that the container runs that image and waits up to 90 seconds for `/health`; if the restart fails, the container runs another image or `/health` fails, it puts the previous image back and mails `HERC_NOTIFY`. A release that could not be verified, backed up or pulled is tried again every hour and mailed once; one that did not start healthy is not tried again until a newer one appears (remove `skip` in the update's state folder to retry);
5. removes the images that are neither the running nor the previous one.

The update and the nightly backup share one lock, so they never overlap. A backup names its copy when it gets the lock, to the second, so a backup that waited for an update never replaces the copy the update took before installing. The 80 % disk check stays in the backup, which every update runs first.

Setting it up on a server (needs `cosign` 3.x, `curl`, `python3` and the backup's set-up already in place). A release replaces only the app image, never the server's copy of the repository: `compose.cloud.yaml`, the Caddy service and the `deploy/` scripts and units are those of the copy, so first bring the copy to a version whose `compose.cloud.yaml` has the `HERC_IMAGE` line (otherwise the update restarts the old image, sees it is not the new one and rolls back), and repeat that by hand when a release changes those files. The copy can be a git checkout or the tag's files unpacked from `git archive`; keep `.env`. An update restarts only the app, so after it, recreate Caddy if `compose.cloud.yaml` or `deploy/caddy-config.sh` changed: `docker compose -f compose.cloud.yaml up -d --force-recreate caddy`.

cosign comes as one binary from its releases on GitHub. Check it against the SHA-256 that the release's `cosign_checksums.txt` lists (3.1.7 is shown here):
```
curl -fsSLo cosign https://github.com/sigstore/cosign/releases/download/v3.1.7/cosign-linux-amd64
echo '51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe  cosign' | sha256sum -c -
sudo install -m 755 cosign /usr/local/bin/cosign
```
`herc-backup.sh` sends its alerts through `herc-mail.py`, so install both together:
```
sudo install -m 755 deploy/herc-update.sh deploy/herc-backup.sh /usr/local/sbin/
sudo install -m 644 deploy/herc-mail.py /usr/local/sbin/
sudo install -m 644 deploy/herc-update.service deploy/herc-update.timer /etc/systemd/system/
sudo install -d -m 755 /etc/herc-update && echo 'APP=<the folder holding compose.cloud.yaml and .env>' | sudo tee /etc/herc-update/conf
sudo systemctl daemon-reload && sudo systemctl enable --now herc-update.timer
```
`conf` may also set `REPO` and `IMAGE` (a fork's releases), `HEALTH_PATH` and `HEALTH_SECONDS`. The image package on the registry must be public so the server needs no login. A package that the workflow of a public repository publishes is linked to it and comes out public: check that the package's page on GitHub says Public after the first release, and change its visibility there if it does not. Run it by hand with `sudo systemctl start herc-update.service`; it prints nothing when there is nothing to do.

To try the rollback once, add `HEALTH_PATH=/assets/rollback-check` to `conf` and run the service: the new image starts, the check fails after 90 seconds and the previous image comes back, with a mail. Any path under `/assets/` that is not one of its files answers 404; other unknown paths redirect to the sign-in page and would pass. Then remove the line and the `skip` file in the update's state folder (`/var/lib/herc-update`) so the next run installs the release.

A release that changes the database is installed like any other; the database upgrades itself at start and keeps `herculaneum.db.before-v<N>`. An older version refuses a newer database, so if a rollback finds the previous version unhealthy too, the mail says so: restore the backup taken just before the update (Backups and restore). For going back from a release that started healthy, see "Going back by hand" below.

### Going back by hand

For a release that started healthy, so the update kept it, but misbehaves. (One that failed `/health` is already rolled back and mailed.) A patch release stays the usual fix: going back is for the time it takes to make one. Run these on the server, in the folder holding `compose.cloud.yaml` and `.env`.

1. **Hold the timer.** `sudo touch /var/lib/herc-update/hold`. While the file exists every run of `herc-update.sh` does nothing and logs one line (`herc-update: held, … nothing done`, in `journalctl -u herc-update`), with no mail; the timer itself keeps running. If an update is running when you create the hold, wait until `systemctl is-active herc-update.service` says `inactive`.
2. **Find the previous image.** `grep '^HERC_IMAGE=' .env` is the running one. The update kept one other image of the repository: `docker image ls --no-trunc --format '{{.Repository}}@{{.Digest}}' ghcr.io/thomartin1/herculaneum` lists both, and `docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' <ref>` gives each one's version. Pick the other one.
3. **Put the previous image back.** Edit `.env` so that the single line `HERC_IMAGE=<the previous reference>` names it.
4. **Restart the app.** `docker compose -f compose.cloud.yaml up -d --no-build --pull never app`.
5. **Check `/health`.** `docker compose -f compose.cloud.yaml exec -T app node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>console.log(r.status))"` prints 200, then `curl -fsS https://<the server's address>/health` from outside, and `docker inspect --format '{{.Image}}' $(docker compose -f compose.cloud.yaml ps -q app)` names the previous image. If `/health` fails and `docker compose -f compose.cloud.yaml logs app` says `was written by a newer version of Herculaneum`, the database moved forward: the release you left upgraded it and an older version refuses it. Go on with step 6. Any other failure is not a database problem; read the logs.
6. **When the database moved forward, restore the backup the update took first.** (A `herculaneum.db.before-v<N>` file in `/data` can only support this: it stays from any earlier upgrade, so it does not tell you the database moved now.) The update ran `herc-backup.sh` just before installing, and that script keeps no clear copy on the server: the copy is the encrypted one in the bucket, `$REMOTE/daily/<stamp>.tar.gz.age`, where `<stamp>` is in UTC. Run `. /etc/herc-backup/target`, then take the newest stamp from `rclone --config /etc/herc-backup/rclone.conf lsf "$REMOTE/daily/"` that is earlier than the update's `installed` line in `journalctl -u herc-update --utc`. Bring it in, decrypt it and copy the unpacked folder into `/data/backups`, as under "To restore a nightly copy on the alpha server" (Backups and restore), then `docker compose -f compose.cloud.yaml stop app` and `docker compose -f compose.cloud.yaml run --rm app node src/admin.js restore /data/backups/<folder> --yes`, which runs on the previous image set in step 3. Repeat steps 4 and 5. What people wrote after the update is lost with the restore, so tell the people concerned.
7. **Remove the hold once a fixed release is out.** The release that is held back is still the newest tag, so as soon as the hold goes the timer would install it again. Publish the fixed release (a higher version), then `sudo rm /var/lib/herc-update/hold`: the next run installs the fixed one. Remove `/var/lib/herc-update/skip` only if you want the timer to retry a digest it skipped.

### Upgrading by hand

On a server that follows releases, stop the timer first (`sudo systemctl disable --now herc-update.timer`; or hold it with the file of "Going back by hand"): `HERC_IMAGE` in `.env` pins the image and `--build` would not replace it, and a local build carries no version, so within 5 minutes the timer would replace it with the newest release. Remove the `HERC_IMAGE` line, upgrade, and enable the timer again afterwards (or remove the hold file, if you held it instead).

The cloud setup (`compose.cloud.yaml`) runs the app on a read-only root filesystem with no capabilities and a memory limit
(`HERC_APP_MEM`, `HERC_CADDY_MEM`, see `.env.example`). Only `/data` and `/tmp` (in memory) are writable; `SQLITE_TMPDIR`
keeps SQLite's temporary files on `/data`, so a purge or erase on a large database does not run out of memory.

The Node base image is pinned by digest in the Dockerfile. `git pull` and `--build` do not move that pin, so Node and
Debian security fixes reach the server only when the digest is changed on purpose: look up the new digest of
`node:26-slim` on Docker Hub, put it in both `FROM` lines (the build stage and the running image), and pull `caddy:2` again (`docker compose pull caddy`).

```
docker compose exec app node src/admin.js backup /data/backups
git pull
docker compose up -d --build
docker compose exec app node src/admin.js check       # every document replays to what is stored
```
After any change to `compose.cloud.yaml` or `deploy/caddy-config.sh`, run `docker compose -f compose.cloud.yaml up -d --force-recreate caddy`. Compose does not restart Caddy when only the script changes, and the script is read only at start, so an edit reaches the running proxy only through this command.
The database upgrades itself at start and keeps a copy (`herculaneum.db.before-v<N>`, delete it once satisfied: it
takes as much space as the database). An older version refuses a newer database, so going back means restoring.

## Monitoring

Two checks tell the operator when the server stops answering (within about half an hour) or its nightly backup stops (26 to 27 hours after the last good backup, normally two to three hours after a missed night). Neither needs a secret or a hosted service.

**From outside.** `.github/workflows/monitor.yml` runs every 15 minutes (at 7, 22, 37 and 52 past the hour) on GitHub Actions with a read-only token. It reads `<address>/health` and fails when two reads a minute apart both miss. GitHub mails the person who last changed the workflow's schedule or re-enabled it (normally the repository owner) about a failed scheduled run, so that mail is the alert. Only the app's own `{"ok":true}` answer counts: a redirect or another page is a miss. The address is not in the repository, though the run's public log prints it, so use an address you already publish: set the repository variable `HERC_MONITOR_URL` to the server's `https://` address (Settings, Secrets and variables, Actions, Variables). While it is unset, or not https, the run fails on purpose, so a monitor that checks nothing is not mistaken for a quiet server. Check that that person's GitHub notification settings send mail for failed Actions runs. GitHub turns scheduled workflows off after 60 days without repository activity; a push, or the Enable button on the workflow's page, turns it back on. Try it from the Actions tab with "Run workflow".

**On the server.** `herc-backup.sh` writes the time of each successful backup to `/var/lib/herc-backup/last-success`. `herc-heartbeat.sh`, run hourly by `herc-heartbeat.timer`, mails `HERC_NOTIFY` once when that time is older than 26 hours, and once when a backup succeeds again. A server with no recorded success is measured from the first run of the check. A mail that could not be sent is tried again the next hour. It runs on its own timer, apart from the update timer, so a broken update does not silence it. Install it (after the backup's own set-up, which gives it `herc-mail.py`):
```
sudo install -m 755 deploy/herc-backup.sh deploy/herc-heartbeat.sh /usr/local/sbin/
sudo install -m 644 deploy/herc-heartbeat.service deploy/herc-heartbeat.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now herc-heartbeat.timer
```
`herc-backup.sh` must be the new version first, or no success time is ever written and the check mails after 26 hours. To try the mail, move the time back: `echo 0 | sudo tee /var/lib/herc-backup/last-success`, run `sudo systemctl start herc-heartbeat.service`, then run the backup (`sudo systemctl start herc-backup.service`) and the check again for the recovery mail.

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

1. **Disk.** History is erased only when an admin purges a document (`admin purge <doc> --yes`); deleting hides it and keeps its space. The table above was measured before embedded images were stored once. Since then
   (measured on 23 December on 1 MB pages, 200 new versions): a new page takes about 0.8 MB if it is mostly images and
   1 MB if it is mostly text and data; a new version that keeps its images adds about 0.005 MB, one that changes text in
   a data-heavy page about 0.16 MB, snapshots included. A version with a new image adds that image. Estimate for 5,000
   documents: about 4.5 GB, and 5 to 12 GB with 10 versions each, before backups.
2. **Search.** It reads every document a person can see, and the server does nothing else meanwhile. At 5,000 documents
   that is under 2 searches per second. A real search index is the next step if this matters.
3. **Writes**, then reads: everything runs on one core. Opening documents is not a concern for a few hundred people.

A starting size for a company: 2 vCPU, 4 GB of memory, 80 GB of SSD. Documents over about 5 MB are refused.
