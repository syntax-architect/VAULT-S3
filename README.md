# VaultS3 — BYO-S3 Backup & Granular Restore for Jira Cloud

VaultS3 is an Atlassian Forge + Forge Remote app that backs up Jira Cloud directly to **your own** AWS S3, Cloudflare R2, or Azure Blob Storage bucket—with **zero customer data custody**, **SHA-256 attachment deduplication**, **Mass-Deletion Anomaly Guard**, **1-click SOC 2 PDF proofs**, and **Dry-Run-First granular restore**.

## Zero Customer Data Custody Guarantee

- Jira issues, comments, worklogs, changelogs, and attachments **never** touch VaultS3 databases, Redis, disks, or vendor S3 buckets.
- Data streams in memory from Jira REST API v3 directly into your bucket in an open, human-readable portable layout (`manifest.json` + gzipped JSONL + `blobs/sha256/<ab>/<hash>` + `README.txt`).
- AWS S3 uses cross-account IAM Role Assumption (`sts:AssumeRole` + unique `ExternalId`) with **no delete permissions**—even if VaultS3 were compromised, your backups cannot be deleted.
- See [TRUST_AND_SECURITY.md](infra/docs/TRUST_AND_SECURITY.md) and [PRIVACY_POLICY.md](infra/docs/PRIVACY_POLICY.md).

## Architecture

```text
Jira Cloud Admin UI (Forge Custom UI — packages/forge-app)
        │  FIT JWT + appSystemToken
        ▼
Forge Remote API & Worker (Node 22 + Fastify + BullMQ — packages/backend)
        ├── Metadata DB (PostgreSQL 16 — zero Jira payloads)
        ├── Job Queue (Redis 7)
        ├── Jira REST API v3 Crawler (POST /search/jql + bulkfetch batches of 100)
        └── BYOS Storage Adapters (AWS S3 / Cloudflare R2 / Azure Blob)
                ▼
Customer-Owned Encrypted & Versioned Bucket
```

## Monorepo Layout

- `packages/shared/` (`@vaults3/shared`) — Shared TypeScript types, AES-256-GCM & SHA-256 crypto helpers, CloudFormation URL builder, and Zod validation schemas.
- `packages/backend/` (`@vaults3/backend`) — Fastify API, BullMQ worker, FIT JWT verifier, BYOS storage adapters, 2026-compliant Jira v3 backup & 7-pass restore engines, Anomaly Guard, alerts, snapshot browser, and SOC 2 PDF generator.
- `packages/forge-app/` (`@vaults3/forge-app`) — Atlassian Forge manifest, resolvers, hourly scheduler, and React Custom UI Admin Panel.
- `infra/` — 1-click AWS CloudFormation template, Terraform module, multi-stage backend Dockerfile, Fly.io config, and Marketplace trust/privacy docs.

## Quickstart (Local Development)

**Prerequisites:** Node.js >= 22, npm, Docker (for PostgreSQL 16 & Redis 7).

```bash
# 1. Copy environment variables
cp .env.example .env

# 2. Start PostgreSQL 16 and Redis 7
docker compose up -d

# 3. Install workspace dependencies
npm install

# 4. Typecheck, build, and test all packages
npm run typecheck
npm run build
npm test

# 5. Run dev servers (in separate terminals)
npm run dev:backend
npm run dev:ui
```

## BYO-S3 Provisioning

- **AWS CloudFormation (1-Click):** Host [infra/cloudformation/vaults3-byos-s3.yaml](infra/cloudformation/vaults3-byos-s3.yaml) on a public HTTPS S3 URL and point `CF_TEMPLATE_URL` to it.
- **Terraform:** See [infra/terraform/README.md](infra/terraform/README.md).

## Deployment

- **Forge Remote Backend (Fly.io):**
  ```bash
  fly deploy -c infra/fly.toml
  ```
  Set secrets (`DATABASE_URL`, `REDIS_URL`, `MASTER_ENCRYPTION_KEY`, `FORGE_APP_ID`, `VAULTS3_AWS_ACCOUNT_ID`, `CF_TEMPLATE_URL`) with `fly secrets set`.
- **Docker:**
  ```bash
  docker build -f infra/Dockerfile.backend -t vaults3-backend .
  ```
- **Atlassian Forge App:** Update `app.id` in `packages/forge-app/manifest.yml` and run `forge deploy` from `packages/forge-app/`.
