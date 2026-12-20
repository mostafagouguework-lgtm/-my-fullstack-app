# Cloudflare runtime (migration in progress)

This folder contains the first runtime slice for Cloudflare:

- `worker.ts` serves the dashboard through the Vite static-assets binding.
- `/sites/:slug/*` and `/sites/:slug/v/:version/*` resolve published deployments in D1 and stream their objects from R2.
- `db.ts` contains typed D1 lookup helpers for projects, deployments and deployment files.
- `auth.ts` implements D1-backed registration, login, session lookup/revocation, logout, PBKDF2-SHA256 password hashes, one-time tokens and per-IP D1 rate-limit buckets.
- The Worker routes registration, login, session lookup, logout, email verification/resend, password reset, and the single-use first-admin claim to the D1 auth handler. All implemented project, domain, team, settings, notification, and admin API prefixes are dispatched to the project API handler.
- `deployment-queue.ts` contains durable D1 queue primitives: conditional lease claims, lease extension, completion, retry/backoff, cancellation of queued jobs, and terminal failure after retry exhaustion.
- Migrations `0002` and `0003` add queue scan indexes and bounded failure diagnostics.
- User-site responses retain the restrictive sandbox CSP and separate cache behavior for HTML and static assets.
- SPA fallback is honored only for extensionless paths when the project's stored `spaFallback` flag is enabled.

## Required bindings

The Worker expects these bindings:

| Binding | Type | Purpose |
| --- | --- | --- |
| `DB` | D1 database | Project, deployment and file metadata |
| `SITES` | R2 bucket | Published site assets |
| `ASSETS` | Workers Static Assets | Vite `dist/` output |

## Important limitations

This is a partial Cloudflare runtime migration and does not yet replace every Express endpoint or guarantee full dashboard parity. The existing Express application still depends on Node filesystem APIs, Multer memory uploads and a synchronous JSON database and must not be deployed as a Cloudflare Worker. The migrated Worker has D1-backed auth, project/domain/admin APIs and an R2 deployment queue. The queue consumer processes one deployment per scheduled invocation. Large archives may exceed Worker CPU/runtime limits and need a production load test.

The D1 schema stores the existing project and deployment records in `data_json`; this Worker reads the project's `spaFallback` setting from that JSON and uses the indexed columns for routing. Apply migrations `0001` through `0004` in order. The deployment pipeline must write each validated file to the exact `object_key` recorded in `deployment_files` before setting the deployment status to `published`.

Do not point production traffic at this Worker until the upload/publish pipeline is migrated and end-to-end tests prove that D1 records and R2 objects are created atomically enough to avoid publishing incomplete sites.

## Queue integration contract

A future upload endpoint must first write the ZIP bytes to a unique R2 key, then insert the deployment, file metadata and `deployment_jobs` row in D1. A queue consumer must call `claimNextDeploymentJob`, validate/extract the archive with explicit entry-count and expanded-size limits, write every validated file to R2, insert all `deployment_files` rows, verify `index.html`, and only then switch `projects.production_deployment_id` to the new published deployment. Failed attempts should call `failDeploymentJob`; successful attempts should call `completeDeploymentJob`. A scheduled recovery trigger can reclaim expired leases using the same claim function.

The helper functions are primitives, not a complete queue consumer. No production route or cron trigger is wired yet.

## Authentication migration caveats

- Existing Express passwords use Node scrypt hashes. Cloudflare's Web Crypto handler currently does not verify those hashes; login returns a specific `409` migration response rather than treating them as invalid credentials. A safe password migration/reset flow is required before existing users can use this Worker auth path. New accounts use PBKDF2-SHA256.
- Registration reads `registrationOpen` from the singleton `platform_config` row and defaults to closed if no row exists. Seed the platform configuration deliberately before enabling registration.
- The Worker supports a single-use first-admin claim protected by `ADMIN_PASSCODE_SHA256`, email verification, resend verification, and password reset. Email delivery requires the Resend secrets and a verified sender domain. The complete Express API is still not fully migrated.
- The auth handler has a per-IP D1 counter for authentication POST routes. Review the threshold and add edge-level protection before production, especially for distributed abuse.
- GitHub Actions currently checks the dashboard build, TypeScript, SQLite application of all D1 migrations, and Worker bundling. Remote D1/R2 and browser-level integration still require the manual live-staging workflow; passing CI alone is not production certification.


## ZIP upload and queue slice

- Upload routes require a valid D1 session and verify project ownership (administrators may deploy to other projects).
- ZIP files are stored under unique `archives/<user>/<deployment>.zip` keys in R2. D1 receives the deployment and queue row after the archive write; the temporary archive is deleted after success.
- The extractor checks archive paths, rejects traversal, symlinks and selected server-side/secret files, limits file count and expanded size, checks suspicious compression ratios, and requires a root `index.html`.
- Extracted files are written under immutable versioned keys in R2. D1 file rows, deployment publication status, production pointer and queue completion are committed in one D1 batch.
- The scheduled handler processes one queued job per invocation. Retry/backoff is persisted in D1. The archive is retained when a job fails so a retry can process it again.
- Current limitations: no Cloudflare Queues binding yet; the Cron trigger polls D1 once per minute. Email verification/recovery and first-admin provisioning are implemented but require external secrets. Custom-hostname provisioning uses Cloudflare for SaaS API and requires an enabled hosting zone. Complete analytics/plan parity and the rest of the Express API remain incomplete; the dashboard's migrated project, domain, team, settings, notification and admin routes are now connected, while remaining Express-only features are still not guaranteed to work against this Worker.
- The archive validator uses JSZip and buffers the archive and extracted entries in memory. Validate CPU/memory behavior with realistic files before production; this is not a claim of unlimited ZIP support.


### Important deployment notes

- Apply migrations `0001` through `0005` to a newly created D1 database before testing registration or dashboard APIs.
- The seeded public configuration opens registration by default, matching the existing Express defaults. No administrator account or admin passcode is seeded.
- Domain TXT/CNAME checks use DNS-over-HTTPS. When the Cloudflare for SaaS API is configured, a successful DNS check creates or refreshes the Custom Hostname and reports TLS as active only after Cloudflare confirms both hostname and certificate activation. Without those secrets, the API reports `awaiting_edge_config`.
- Project deletion removes associated R2 assets and archives before deleting the D1 project record. Deletion is rejected while one of the project's jobs is actively processing.
- Rollback switches the production pointer to an already-published immutable deployment; it does not rebuild or copy its objects.


- Admin endpoints require a D1 user row with `role='admin'`. This migration does not yet provide a safe first-admin claim or passcode provisioning flow; do not expose admin functionality until that bootstrap is configured securely.
- Existing Express scrypt password hashes still require a dedicated migration/recovery path; new Worker-created accounts use PBKDF2-SHA256.


## Authentication and first administrator

The Worker auth routes now include one-time email verification, password reset, and first-admin claiming:

- Legacy Express passwords use the exact Node scrypt parameters and salt encoding from `server/security/crypto.ts`. After a successful legacy login, the Worker immediately replaces the scrypt value with a fresh PBKDF2-SHA256 hash. Failed guesses never modify the stored hash.
- New verification and password-reset tokens are random, stored only as SHA-256 hashes in D1, expire, and can be consumed once. Password reset revokes every active session.
- Email delivery uses the Resend HTTP API. Configure Worker secrets `RESEND_API_KEY` and `EMAIL_FROM`, plus the non-secret `APP_URL` variable. If email is not configured, no reset or verification token is exposed in an API response.
- First-admin claim requires an authenticated account and `ADMIN_PASSCODE_SHA256` Worker secret containing the SHA-256 hex digest of a strong, one-time passcode. The SQL promotion is conditional on no administrator existing, so concurrent claims cannot create two first administrators. Never store the raw passcode in Git, D1 migrations, or `wrangler.toml`.

Generate the passcode locally and store only its SHA-256 digest as the Worker secret. For example:

```sh
PASSCODE="$(openssl rand -hex 32)"
printf '%s' "$PASSCODE" | sha256sum
# Copy the 64-character digest into ADMIN_PASSCODE_SHA256.
# Keep PASSCODE in a password manager; do not commit or paste it into chat.
unset PASSCODE
```

The first account must also have a verified email. If no valid digest is configured, the public config reports the bootstrap as unavailable and the claim endpoint rejects the request.

Configure secrets with Wrangler (use the staging config when testing staging):

```sh
npx wrangler secret put ADMIN_PASSCODE_SHA256
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put EMAIL_FROM
```

Set `APP_URL` as a Worker variable to the deployed dashboard origin. For Resend, verify the sender domain before expecting delivery. The email provider account and DNS verification are external prerequisites.

## Custom domains and real HTTPS

After the owner TXT record and CNAME both resolve correctly, the Worker can create or refresh a Cloudflare for SaaS custom-hostname record through the Cloudflare API. A hostname is only routed to a project after Cloudflare reports both the custom hostname and its certificate as active. The Worker then maps that hostname to the published project in D1 and serves its files from R2. Cloudflare-provided ownership TXT, certificate-validation TXT/CNAME, or HTTP challenge records are returned and displayed in the dashboard when Cloudflare requires them.

Required Worker secrets:

- `CF_API_TOKEN`: scoped to the hosting zone with permission to read the zone and create/read custom hostnames / manage SSL for SaaS.
- `CF_ZONE_ID`: the zone ID where Cloudflare for SaaS custom hostnames are enabled.

Optional Worker variable:

- `CF_CUSTOM_HOSTNAME_TARGET`: the exact CNAME target customers must use. This value is mandatory; if omitted, the API refuses to create the domain and returns a configuration error.

Cloudflare for SaaS must already be enabled for the hosting zone and its fallback origin must be configured to this Worker/hosting edge. DNS alone does not create a custom hostname or issue a certificate. The API reports `pending`, `awaiting_edge_config`, or `failed` until Cloudflare confirms the active edge and TLS state. Apex domains generally require provider-supported flattening/ALIAS rather than a conventional CNAME; follow the DNS instructions shown by the provider.

## Live staging test

`.github/workflows/cloudflare-live-smoke.yml` is an opt-in integration workflow. It builds and deploys an isolated staging Worker, applies migrations to a dedicated remote D1 database, registers a test account, uploads a ZIP, waits for the scheduled queue consumer, and fetches the published page from R2 through the live Worker.

Before running it, create a dedicated non-production D1 database named `gog-deploy-staging` and a separate R2 bucket. Set `CF_STAGING_D1_DATABASE_NAME` to exactly `gog-deploy-staging`, then configure these repository Actions secrets:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `CF_STAGING_D1_DATABASE_NAME`
- `CF_STAGING_D1_DATABASE_ID`
- `CF_STAGING_R2_BUCKET`

Set the repository Actions variable `ENABLE_CLOUDFLARE_LIVE_SMOKE` to `true`; the workflow will then run on pushes to `cloudflare-migration` (and can be manually dispatched when available). Keep it unset or false to skip all live staging operations. It intentionally does not target the production database or bucket. The workflow has not been run against a live account until its run is explicitly green. Domain provisioning additionally requires the Cloudflare for SaaS secrets above and a zone configured for custom hostnames.

For the live smoke workflow, the Worker URL is resolved from the account's workers.dev subdomain after deployment. The staging token needs Workers Scripts edit, D1 edit, R2 object read/write, and account Workers subdomain read permissions. Keep staging resources separate from production.

To configure the domain/email secrets on the deployed Worker, use:

```sh
npx wrangler secret put CF_API_TOKEN
npx wrangler secret put CF_ZONE_ID
npx wrangler secret put CF_CUSTOM_HOSTNAME_TARGET
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put EMAIL_FROM
npx wrangler secret put ADMIN_PASSCODE_SHA256
```

Set `APP_URL` with `wrangler secret put APP_URL` or a non-secret Worker variable. `CF_CUSTOM_HOSTNAME_TARGET` should be the actual Cloudflare for SaaS CNAME target configured for the fallback origin, not an assumed hostname.
