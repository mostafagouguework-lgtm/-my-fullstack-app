# GOG Deploy — Cloudflare migration

This branch contains a Cloudflare Worker implementation for the dashboard and static-site hosting. It is a migration branch, not a production deployment.

## Runtime architecture

- `cloudflare/worker.ts` serves the Vite dashboard through Workers Static Assets and dispatches API requests.
- `cloudflare/auth.ts` implements D1-backed registration, login, sessions, legacy password verification, email verification, password recovery and first-admin claiming.
- `cloudflare/projects.ts` implements migrated project, deployment metadata, domain, team, profile/settings, notification and admin endpoints.
- `cloudflare/deployments.ts` serves the authenticated starter ZIP, accepts ZIP uploads, stores archives in R2, writes D1 deployment jobs and processes one job per scheduled invocation.
- `cloudflare/deployment-queue.ts` provides D1 lease, attempt-fenced ownership, retry, cancellation and completion primitives. Expired final attempts mark both the queue job and deployment failed.
- Published files and archives live in R2; D1 stores users, sessions, projects, deployments, file metadata, domains and queue state.
- Custom domains are served only when the matching D1 domain row has both `verification_status='verified'` and `ssl_status='active'`.

Required Worker bindings:

| Binding | Type | Purpose |
| --- | --- | --- |
| `DB` | D1 | Application metadata and durable queue |
| `SITES` | R2 | ZIP archives and published website files |
| `ASSETS` | Workers Static Assets | Dashboard build output |

## Migrated API routes

- Auth: register, login, current session, logout, email verification and resend, forgot/reset password, first-admin claim. The insecure legacy `/api/auth/admin-passcode` route is intentionally not migrated; administrator setup uses verified email plus a one-time passcode digest stored as a Worker secret.
- Health: public `GET /api/health` checks D1 availability and reports aggregate queue counts without exposing filesystem paths or account data.
- Projects and deployments: project CRUD, ZIP upload/deploy, deployment listing/details, cancel queued job, rollback.
- Domains: add/list, DNS verification, Cloudflare custom-hostname provisioning, set primary, remove.
- Workspace: team list/invite/remove, profile update, password change, notifications.
- Admin: overview, users, plans and platform configuration.
- Public: plans and platform configuration.

The Worker dispatch guard explicitly includes the project, deployment, dashboard, admin, team, settings, notification and domain API prefixes. Other Express endpoints are not automatically available; this is not full Express parity.

## Authentication and account migration

### Existing Express passwords

The Worker verifies the legacy Express `scrypt:<salt-hex>:<digest-hex>` format using the same scrypt parameters and salt encoding as `server/security/crypto.ts`. On a successful login only, it immediately replaces that password hash with a fresh PBKDF2-SHA256 hash. Failed password attempts do not modify stored credentials.

New Worker accounts use PBKDF2-SHA256. Password-reset tokens are random, stored as SHA-256 hashes, expire after 30 minutes and can be used once. A successful reset revokes all sessions for that account.

### Importing existing Express accounts and passwords

The local helper `scripts/migrate-express-users-to-d1.mjs` converts the legacy `data/db.json` user records and plan records into an idempotent D1 SQL file. It preserves supported `scrypt` hashes (so the first successful Worker login upgrades them to PBKDF2-SHA256) and already-modern PBKDF2 hashes. It does not upload or read the source file remotely.

Run it locally from the repository root:

```sh
node scripts/migrate-express-users-to-d1.mjs ./data/db.json ./express-users-import.sql
npx wrangler d1 execute gog-deploy --remote --file=./express-users-import.sql
```

Run the SQL against a dedicated staging D1 database first by selecting that database name explicitly. The export contains account emails and password hashes, is created with owner-only file permissions, refuses to overwrite an existing file, and is ignored by Git. Keep it private and securely delete it after migration. Existing sessions and one-time tokens are deliberately not imported; everyone must sign in again. This helper migrates accounts and plan records only; it does not move project ZIPs or published site files from the old local filesystem.

### Email verification and recovery

Email is delivered through the Resend HTTP API. Configure Worker secrets `RESEND_API_KEY` and `EMAIL_FROM`, and set `APP_URL` to the public dashboard origin. Verify the sender domain in Resend before expecting delivery.

Verification tokens expire after 24 hours and can be consumed once. The verification email opens a confirmation page; password-reset emails open a reset form. If email delivery is not configured, resend-verification and forgot-password return a service/configuration error rather than exposing token previews.

### First administrator

No admin user or passcode is seeded. The first administrator must:
1. Register or sign in.
2. Verify the account email.
3. Enter the one-time passcode in Account Settings.

The Worker secret `ADMIN_PASSCODE_SHA256` must contain the SHA-256 hex digest of a strong passcode. The database promotion uses a conditional update that succeeds only while no administrator exists, preventing concurrent first-admin claims.

Generate a passcode locally and store the raw value in a password manager. Put only its digest in the Worker secret:

```sh
PASSCODE="$(openssl rand -hex 32)"
printf '%s' "$PASSCODE" | sha256sum
# Copy the 64-character digest into ADMIN_PASSCODE_SHA256.
# Save the raw PASSCODE in a password manager, then:
unset PASSCODE
```

Never put the raw passcode in Git, D1, migrations, chat, or `wrangler.toml`.

## ZIP deployment and queue

- Upload requests require an authenticated session and verify project ownership.
- ZIP archives are written to unique R2 keys before the D1 deployment/job records are inserted.
- The consumer validates ZIP central-directory records before extraction, rejects traversal, symlinks, restricted secrets/executables, duplicate or case-colliding paths and file/directory collisions; it checks declared expanded sizes before decompression, enforces actual expanded-size and compression-ratio limits, and requires a root `index.html`.
- ZIP64 and multi-disk archives are intentionally rejected; the platform upload and file-count limits do not require those formats.
- The dashboard now sends raw ZIP bodies; the Worker streams them to R2 instead of buffering the upload request. Legacy multipart uploads remain accepted for compatibility.
- Plan upload limits are 25 MB (Free), 50 MB (Pro), and 100 MB (Business) per ZIP. The Worker enforces a 100 MB hard ceiling for expanded files per deployment, while total account storage remains plan-specific (100 MB / 2 GB / 20 GB). These are configured ceilings, not a guarantee that every archive can be processed within the selected Workers CPU/memory plan; verify representative archives in staging.
- Cloudflare Workers Free has a 10 ms CPU limit per HTTP/Cron invocation and 128 MB memory; Paid Workers allow a higher configurable CPU budget. The scheduled ZIP consumer still buffers the archive and extracted file bytes, so large archives are not guaranteed to work on Free. Treat the published plan upload sizes as upper bounds, test real archives in staging, and use a paid CPU budget or an external build pipeline for larger sites. See [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
- Validated site files are stored under immutable versioned R2 keys.
- D1 file metadata is inserted in bounded 200-file JSON chunks to stay below Worker/D1 binding limits; deployment publication, production pointer and queue completion are committed together only after all files have been written and the worker still owns its fenced lease.
- Each retry writes to an attempt-specific R2 prefix, so a stale worker cannot delete or overwrite the current attempt's files.
- Failed jobs use persisted retries/backoff. The archive is retained for retry; successful archives are removed on a best-effort basis; cleanup failures do not roll back published sites.
- Cron polls D1 once per minute and processes one job per scheduled invocation. Cloudflare Queues is not yet configured.

ZIP extraction and file buffering use Worker memory/CPU. Test realistic archive sizes and workload before production; this is not unlimited hosting capacity.

## Custom domains and HTTPS

Custom-domain provisioning requires Cloudflare for SaaS to be enabled for the hosting zone and its fallback origin to route to this hosting Worker/edge.

Configure:

- `CF_API_TOKEN`: scoped to the hosting zone with Cloudflare Custom Hostnames / SSL and Certificates read/write permissions.
- `CF_ZONE_ID`: the hosting zone ID where Custom Hostnames are enabled.
- `CF_CUSTOM_HOSTNAME_TARGET`: the exact Cloudflare for SaaS CNAME target customers must use. This is mandatory; the API refuses to create a domain if no real target is configured.

The domain UI first displays the platform ownership TXT record and CNAME target. After DNS is verified, the Worker creates or refreshes the Cloudflare Custom Hostname. Cloudflare may return additional ownership TXT, certificate-validation TXT/CNAME or HTTP challenge records; these are saved and displayed in the dashboard. The user must configure any returned records and run verification again.

A domain is not routed to a project until Cloudflare reports both hostname status and certificate status as `active`. DNS verification alone does not mean HTTPS is ready. Apex domains generally need DNS-provider-supported CNAME flattening or ALIAS records.

## Local and staging configuration

Apply migrations `0001` through `0006` to a new D1 database before testing. The seed migration creates Free/Pro/Business plans and opens registration by default; it does not create an administrator.

For the normal Worker deployment, replace the D1 placeholder in `wrangler.toml`, set the correct R2 bucket and configure the bindings for your own account. Do not point this migration branch at production data until the live staging test and browser-level checks have passed.

Configure Worker secrets (use the matching staging config when testing staging):

```sh
npx wrangler secret put ADMIN_PASSCODE_SHA256
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put EMAIL_FROM
npx wrangler secret put CF_API_TOKEN
npx wrangler secret put CF_ZONE_ID
npx wrangler secret put CF_CUSTOM_HOSTNAME_TARGET
```

Set `APP_URL` as a Worker variable or secret to the deployed dashboard origin.

## Automated checks

The GitHub Actions migration workflow checks:
- Vite dashboard build and TypeScript.
- ZIP archive path, payload, restricted-file and collision regression tests.
- Legacy scrypt verification and PBKDF2 password verification.
- API dispatch prefixes, auth route presence and custom-domain safety guards.
- All D1 migrations against SQLite.
- Worker bundle generation.

Passing CI does not prove a live D1/R2 deployment or live custom-domain HTTPS.

### Live Cloudflare staging smoke test

The opt-in workflow `.github/workflows/cloudflare-live-smoke.yml` deploys an isolated Worker, applies migrations to a dedicated staging D1 database, registers a test user, checks the health endpoint and authenticated APIs, validates the starter ZIP download, uploads a small ZIP, waits for the scheduled consumer, and confirms the published HTML is served from R2.

Before enabling it, create a separate D1 database named `gog-deploy-staging` and a separate R2 bucket. Add these GitHub Actions secrets:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `CF_STAGING_D1_DATABASE_NAME` (exactly `gog-deploy-staging`)
- `CF_STAGING_D1_DATABASE_ID`
- `CF_STAGING_R2_BUCKET`

Then set the repository Actions variable `ENABLE_CLOUDFLARE_LIVE_SMOKE` to `true`. The live workflow is skipped when that variable is absent or false. It never targets the production D1 database or R2 bucket. It does not yet test Resend delivery or custom-domain HTTPS; those require separate real-domain checks.

## Known limitations

- The legacy `/api/auth/admin-passcode` backdoor is intentionally not migrated; use the verified-email first-administrator claim flow instead. Billing/checkout, payment processing and full analytics parity are not implemented in this migration.
- Cron polling processes one deployment per minute; Cloudflare Queues and higher-throughput processing are future work.
- ZIP extraction is memory/CPU bounded and needs realistic load testing.
- The live staging workflow has not passed against a real Cloudflare account until a run is explicitly green.
- This branch has not been deployed to production. Keep `main` and production resources unchanged until staging and browser acceptance tests pass.
