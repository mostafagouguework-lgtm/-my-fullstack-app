# GOG Deploy — free KV staging

This is an isolated staging configuration. It uses the existing staging D1 database and the Cloudflare KV namespace created for this experiment. It does not require an R2 bucket or a payment card.

## Deployment path

- ZIP archives are inspected and extracted in the user's browser.
- The browser sends the extracted files to the KV deployment API.
- The Worker validates each path, file count, sizes, and project ownership before writing files to KV.
- D1 stores project, deployment, and file metadata.
- Published files are served from KV under `/sites/{slug}/` and versioned paths.
- Project deletion removes its KV objects.

## Free-tier safety limits

The staging implementation deliberately caps each deployment at:
- 25 MB compressed ZIP upload.
- 25 MB expanded site content.
- 90 files per deployment.
- 25 MB per individual KV value.
- 350 characters per file path, with the final UTF-8 KV key also checked against the 512-byte key limit.

Cloudflare KV free-tier daily write/read limits and the 1 GB namespace storage limit still apply. A deployment with many files consumes one KV write per file. If a daily quota is exhausted, deployment may fail until the quota resets. These limits are not a guarantee of unlimited free hosting.

## Build and deploy

Build the dashboard first, then deploy only with this explicit staging config:

```sh
npm ci
npm run build
npx wrangler deploy --config wrangler.kv-staging.toml
```

Do not deploy with the production `wrangler.toml` for this experiment. No Worker has been deployed by this change. The draft pull request must pass CI and a live staging smoke test before anyone considers merging or production deployment.

## Current boundaries

- D1 remains the source of truth for accounts and metadata.
- This staging branch does not implement billing.
- Custom domains still require a correctly configured Cloudflare for SaaS target and certificate setup.
- Email verification/reset still require configured email secrets.
- The original R2 migration branch and `main` are unchanged.
