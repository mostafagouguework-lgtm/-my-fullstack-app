# GOG Deploy — Cloudflare Migration Plan

Status: architecture assessment; implementation is not complete.

## Existing application architecture

- React + Vite frontend.
- Express API/server in `server.ts`.
- `server/db.ts` persists application data in a local JSON file under `DATA_DIR`.
- `server/deployment/engine.ts` extracts uploaded ZIP files and stores published website assets on the local filesystem.
- Deployment jobs are coordinated by process-local in-memory queue state.

## Why the current app cannot be deployed unchanged to Cloudflare Workers

The current backend expects a persistent local filesystem and a long-running Node/Express process. A static Vite deployment would publish only the frontend. Adding a Wrangler configuration alone would not migrate API routes, database persistence, uploaded archives, published assets, or background deployment jobs.

## Target Cloudflare architecture

1. **Frontend:** build the Vite app and serve its static assets through Cloudflare.
2. **API:** port Express routes and middleware to a Worker-compatible entry point.
3. **D1:** replace JSON-file persistence with relational tables and versioned SQL migrations.
4. **R2:** store uploaded ZIP archives and published site assets using stable object keys.
5. **Deployment jobs:** replace in-memory queue state with durable job processing, persisted status, retry rules, and idempotency.
6. **Routing:** implement path-based site hosting first. Add wildcard subdomains and custom domains only after the core publish-and-serve flow passes tests.

## Required implementation and verification

- [ ] Inventory every API route and its database/filesystem dependencies.
- [ ] Design D1 schema and SQL migrations for users, sessions, projects, deployments, files, domains, and activity records.
- [ ] Implement and test a D1 repository layer; remove direct JSON-file persistence.
- [ ] Implement and test R2 upload, extraction, publication, serving, and deletion flows.
- [ ] Port authentication, authorization, validation, and security middleware.
- [ ] Implement durable deployment job processing, retries, and failure recovery.
- [ ] Configure Worker bindings and environment variables without committing secrets.
- [ ] Test registration, login, logout, session expiry, permissions, ZIP validation, quotas, publishing, asset delivery, rollback, and deletion.
- [ ] Deploy a preview and run end-to-end tests before production.

## Safety note

This document is an assessment and implementation plan, not a claim that the Cloudflare migration is complete. Keep the original `main` branch unchanged. Do not deploy this branch to production until the required implementation and tests are complete. Never commit API tokens, passwords, or session secrets.
