# Cloudflare runtime (migration in progress)

This folder contains the first runtime slice for Cloudflare:

- `worker.ts` serves the dashboard through the Vite static-assets binding.
- `/sites/:slug/*` and `/sites/:slug/v/:version/*` resolve published deployments in D1 and stream their objects from R2.
- `db.ts` contains typed D1 lookup helpers for projects, deployments and deployment files.
- `auth.ts` implements D1-backed registration, login, session lookup/revocation, logout, PBKDF2-SHA256 password hashes, one-time tokens and per-IP D1 rate-limit buckets.
- The Worker routes `/api/auth/register`, `/api/auth/login`, `/api/auth/me` and `/api/auth/logout` to those handlers.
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

This is a partial Cloudflare runtime migration. It does **not** yet replace the complete Express API, all dashboard endpoints, rollback, domain verification, or admin routes. The existing Express application still depends on Node filesystem APIs, Node crypto/scrypt, Multer memory uploads, JSZip and a synchronous in-memory JSON database and must not be deployed as a Cloudflare Worker. The queue consumer currently processes one deployment per scheduled invocation. Large archives may exceed Worker CPU/runtime limits and need a production load test.

The D1 schema stores the existing project and deployment records in `data_json`; this Worker reads the project's `spaFallback` setting from that JSON and uses the indexed columns for routing. Apply migrations `0001` through `0004` in order. The deployment pipeline must write each validated file to the exact `object_key` recorded in `deployment_files` before setting the deployment status to `published`.

Do not point production traffic at this Worker until the upload/publish pipeline is migrated and end-to-end tests prove that D1 records and R2 objects are created atomically enough to avoid publishing incomplete sites.

## Queue integration contract

A future upload endpoint must first write the ZIP bytes to a unique R2 key, then insert the deployment, file metadata and `deployment_jobs` row in D1. A queue consumer must call `claimNextDeploymentJob`, validate/extract the archive with explicit entry-count and expanded-size limits, write every validated file to R2, insert all `deployment_files` rows, verify `index.html`, and only then switch `projects.production_deployment_id` to the new published deployment. Failed attempts should call `failDeploymentJob`; successful attempts should call `completeDeploymentJob`. A scheduled recovery trigger can reclaim expired leases using the same claim function.

The helper functions are primitives, not a complete queue consumer. No production route or cron trigger is wired yet.

## Authentication migration caveats

- Existing Express passwords use Node scrypt hashes. Cloudflare's Web Crypto handler currently does not verify those hashes; login returns a specific `409` migration response rather than treating them as invalid credentials. A safe password migration/reset flow is required before existing users can use this Worker auth path. New accounts use PBKDF2-SHA256.
- Registration reads `registrationOpen` from the singleton `platform_config` row and defaults to closed if no row exists. Seed the platform configuration deliberately before enabling registration.
- The current Worker auth slice does not yet implement first-admin claim, environment admin passcode, forgot/reset password, email verification confirmation, or the complete profile/admin API. One-time token storage exists, but delivery and confirmation workflows still need implementation.
- The auth handler has a per-IP D1 counter for authentication POST routes. Review the threshold and add edge-level protection before production, especially for distributed abuse.
- No TypeScript build, D1 migration execution, browser session test, or end-to-end test has been run from this repository integration. Treat this as migration code in progress, not production-ready authentication.


## ZIP upload and queue slice

- Upload routes require a valid D1 session and verify project ownership (administrators may deploy to other projects).
- ZIP files are stored under unique `archives/<user>/<deployment>.zip` keys in R2. D1 receives the deployment and queue row after the archive write; the temporary archive is deleted after success.
- The extractor checks archive paths, rejects traversal, symlinks and selected server-side/secret files, limits file count and expanded size, checks suspicious compression ratios, and requires a root `index.html`.
- Extracted files are written under immutable versioned keys in R2. D1 file rows, deployment publication status, production pointer and queue completion are committed in one D1 batch.
- The scheduled handler processes one queued job per invocation. Retry/backoff is persisted in D1. The archive is retained when a job fails so a retry can process it again.
- Current limitations: no Cloudflare Queues binding yet; the Cron trigger polls D1 once per minute. Email verification and recovery, first-admin provisioning, complete analytics/plan parity, custom-hostname activation, and the rest of the Express API are not migrated. The browser dashboard therefore is not fully functional against this Worker yet.
- The archive validator uses JSZip and buffers the archive and extracted entries in memory. Validate CPU/memory behavior with realistic files before production; this is not a claim of unlimited ZIP support.


### Important deployment notes

- Apply migrations `0001` through `0005` to a newly created D1 database before testing registration or dashboard APIs.
- The seeded public configuration opens registration by default, matching the existing Express defaults. No administrator account or admin passcode is seeded.
- Domain TXT/CNAME checks use DNS-over-HTTPS. A successful TXT/CNAME check does not mean a Cloudflare Custom Hostname or TLS certificate has been provisioned; the API deliberately reports `awaiting_edge_config`.
- Project deletion removes associated R2 assets and archives before deleting the D1 project record. Deletion is rejected while one of the project's jobs is actively processing.
- Rollback switches the production pointer to an already-published immutable deployment; it does not rebuild or copy its objects.


- Admin endpoints require a D1 user row with `role='admin'`. This migration does not yet provide a safe first-admin claim or passcode provisioning flow; do not expose admin functionality until that bootstrap is configured securely.
- Existing Express scrypt password hashes still require a dedicated migration/recovery path; new Worker-created accounts use PBKDF2-SHA256.
