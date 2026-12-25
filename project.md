# VaultS3 — BYO-S3 Backup & Granular Restore for Jira Cloud

> **Antigravity Master Context & Engineering Blueprint (Single Source of Truth)** **Last Updated:** December 25, 2026 | **Target Launch:** April 1, 2027 | **Distribution:** Atlassian Marketplace (Forge + Forge Remote)

---

## 1. Non-Negotiable Agent Rules (Read Before Every Task)

When working on this codebase, always enforce these architectural, product, and compliance invariants:

1. **Zero Customer Data Custody (BYOS-First):** NEVER persist customer Jira issues, comments, attachments, or PII in our PostgreSQL database, Redis, or our own S3 buckets. All backup payloads stream directly from Jira Cloud REST API v3 into the customer's own storage bucket (AWS S3, Cloudflare R2, or Azure Blob Storage). Our database stores *only* tenant metadata, job status, snapshot pointers, SHA-256 manifest hashes, and audit logs.
2. **2026 Jira REST API v3 Compliance Only:** NEVER use the removed `/rest/api/3/search` endpoint or `startAt` offset pagination. ALWAYS use the two-stage Enhanced JQL pipeline:
   * Stage 1: `POST /rest/api/3/search/jql` with **project-scoped, bounded JQL**, `maxResults: 5000`, `fields: ["id"]`, paginating strictly via `nextPageToken`.
   * Stage 2: Parallel `POST /rest/api/3/issue/bulkfetch` in batches of 100 issue IDs, with separate pagination for issues that have >20 comments or >20 changelog entries.
3. **Never Overwrite Blindly (Dry-Run First):** Every restore operation MUST generate a deterministic **Dry-Run Diff Preview** showing exactly what will be created, updated, or skipped (including unmapped users, missing custom fields, or deleted issue types) before executing a single write API call.
4. **Zero-Friction UX Over Enterprise Bloat:** Every workflow must be simpler than Rewind and GitProtect. Connecting AWS S3 must take under 3 minutes via a 1-click CloudFormation / Terraform IAM Role (`sts:AssumeRole` with `ExternalId`)—never force admins to paste root AWS keys.
5. **Strict Tenant Isolation:** Every Forge Remote API call MUST verify Atlassian's Forge Invocation Token (FIT / JWT) and scope every database query and background job strictly by Atlassian `cloudId`. Never log customer issue text, tokens, or presigned URLs.

---

## 2. Market Research & Why This Product Wins (Verified Dec 2026)

### 2.1 Hard 2026 Platform Triggers

* **Legacy Jira Backup API Shutdown (March 30, 2026):** Atlassian permanently deactivated `/rest/backup/1/export/runbackup`, returning `403 "This feature is only accessible from the UI."` Thousands of small and mid-sized teams running free Python/cron backup scripts were broken overnight.
  * Verbatim user report (`elvquant`, Apr 20, 2026): *"Now it is happened ... Atlassian has deactivated the Backup-API! (403) 'This feature is only accessible from the UI.'"* ([datreeio/jira-backup-py #27](https://github.com/datreeio/jira-backup-py/issues/27))
  * Verbatim user report (`PiecePaperCode`, May 11, 2026): *"The new API does not allow you to download backups to your own storage (BYOS = Bring Your Own Storage)... If you need to download the backups yourself, you must upgrade to the Premium plan and configure your own AWS S3 storage..."* ([datreeio/jira-backup-py #27](https://github.com/datreeio/jira-backup-py/issues/27))
* **Jira Standard Plan Lock-Out:** Atlassian's native Backup & Restore (launched Feb 2026) is gated strictly to **Premium and Enterprise** plans, caps retention at **30 days**, supports **whole-app restore only** (no single-issue or single-project restore), and costs **\$7,000/yr (Jira) + \$5,000/yr (Confluence) at 1,000 users** ([Arvex Nov 2026](https://arvex.one/atlassian-cloud-backup-2026-native-loesung-vs-third-party-anbieter-im-vergleich/), [Atlassian Community](https://community.atlassian.com/forums/discussion/3189350/no-jira-backup-for-standard-level)).
* **Data Center Forced Migration Tailwind:** Atlassian stopped selling Data Center to new customers on **March 30, 2026**, stops expansions **March 30, 2028**, and moves Data Center to read-only **March 28, 2029** ([Atlassian Data Center EOL](https://www.atlassian.com/licensing/data-center-end-of-life)). Migrating orgs urgently need S3-owned backups for SOC 2 and ISO 27001 audits.
* **0% Atlassian Forge Revenue Share:** Effective January 1, 2026, Atlassian charges **0% Marketplace revenue share** on the first **\$1,000,000 USD** in lifetime revenue for Forge apps ([Atlassian Developer Blog](https://www.atlassian.com/blog/development/updates-to-marketplace-revenue-share-2026), [Flower BPM](https://flower-bpm.com/blog/marketplace-prices)). Atlassian handles global USD billing, invoicing, tax, and payouts natively.

### 2.2 Competitor Matrix & Verified 2026 Customer Complaints

| Competitor | 100-User Jira Cloud Price | BYO-S3 Included? | Verified Customer Complaints & Structural Weaknesses (2025–2026) |
| :--- | :--- | :--- | :--- |
| **Rewind Backups** ([Marketplace](https://marketplace.atlassian.com/apps/1226389/rewind-backups-for-jira), [G2](https://www.g2.com/products/rewind-backups/reviews?qs=pros-and-cons)) | \$400/mo Std / \$520/mo Adv | Only on \$520/mo Adv | **G2 Top Cons:** *"Limited Backup Controls"* (frequency/retention/scope), *"Per-License Costs: pricing depends more on license count than actual usage"*, *"The current data retention period is too short for our needs."* Over 50% of Rewind's AWS spend is S3 storage ([Rewind Eng](https://rewind.com/category/engineering/)). |
| **GitProtect** ([Capterra Dec 2026](https://www.capterra.com/p/247717/GitProtect/)) | \$400/mo (\$700 w/ Confluence) | Yes | **Capterra Verdict (Dec 2026):** *"some reviewers cite cost and complexity when configuring custom storage"* and *"smaller projects may find the cost difficult to justify."* Reviewers also ask for finer control over intervals and retention. |
| **HYCU** ([Comparison](https://arvex.one/atlassian-cloud-backup-2026-native-loesung-vs-third-party-anbieter-im-vergleich/)) | \$400/mo | Yes (BYOS-only) | Enterprise pricing floor (\$4/user/mo); heavy enterprise suite overkill for 25–250 user Jira teams. |
| **Revyz** ([Marketplace](https://marketplace.atlassian.com/apps/1228694/revyz-command-center-for-jira-backup-configuration-restore?tab=pricing)) | \$320/mo (\$3.20/u) | Optional add-on | Acquired by Spin.AI (Apr 28, 2026); moving upmarket into enterprise cyber-resilience suites. |
| **ProBackup** ([Marketplace](https://marketplace.atlassian.com/apps/1228273/probackup-for-jira?tab=pricing)) | \$280/mo Mkt (\$390 Adv) / \$25–\$69 off-Mkt | No (vendor-hosted) | Off-Marketplace plans bypass Atlassian procurement/SSO/billing and store data on vendor servers. |
| **Advanced Backup** ([Marketplace](https://marketplace.atlassian.com/apps/3279757994/advanced-backup)) | \~\$1/u/mo + paid add-on | Separate paid add-on | External S3/Azure requires purchasing a separate *External Storage Extension* add-on. |
| **Atlassian Native** ([Arvex](https://arvex.one/atlassian-cloud-backup-2026-native-loesung-vs-third-party-anbieter-im-vergleich/)) | Premium/Enterprise only (\$7K/yr at 1,000u) | Premium/Ent only | Locks out Jira Standard; 30-day retention cap; whole-app restore only (no granular issue/project restore). |

---

## 3. Product Spec: Full Parity + "10x Better" Advantages

VaultS3 must deliver **100% of the core capabilities** buyers expect from Rewind/GitProtect, plus **7 concrete upgrades** that directly fix their G2/Capterra complaints:

### 3.1 Core Parity Features (Must-Have for Launch)

* **Automated Scheduled Backups:** Daily (or custom cron: every 6h / 12h / daily / weekly) incremental backups of Jira Cloud projects, issues, subtasks, epics, comments, worklogs, issue links, remote links, sprints, boards, custom field schemas, and attachments.
* **On-Demand Manual Snapshots:** Trigger a full or single-project snapshot before risky bulk edits, CSV imports, or migrations.
* **Granular Point-in-Time Restore:** Restore a single deleted issue, a JQL-filtered batch of issues, or an entire project from any historical snapshot—with attachments, comments, worklogs, parent/child hierarchy, and links intact.
* **In-App Snapshot Browser & Search:** Browse historical snapshots inside Jira Admin without opening AWS Console; search by issue key, summary, project, or date.
* **Failure & Status Alerts:** Instant Slack, Microsoft Teams, email, and generic webhook notifications on backup success, warnings, or failures.

### 3.2 "10x Better" Differentiators (Our Moat)

1. **3-Minute 1-Click BYO-S3 Onboarding:** Generate a pre-filled **AWS CloudFormation Launch URL** (and copyable Terraform module) that creates an encrypted, versioned, private S3 bucket + least-privilege Cross-Account IAM Role with `ExternalId`. Zero root keys, zero manual JSON policy debugging. Also natively supports **Cloudflare R2** (zero egress fees) and **Azure Blob Storage**.
2. **Visual Dry-Run Diff Preview Before Restore:** Before restoring any issue or project, display a clean side-by-side diff (Snapshot vs. Live Jira) highlighting changed fields, missing custom fields, deactivated assignees (with fallback user mapping), and exact API write count. Eliminates restore anxiety.
3. **Mass-Deletion / Anomaly Guard ("Ransomware & Bad-Script Radar"):** Automatically compare each snapshot's project/issue/attachment counts against the previous run. If >5% (configurable threshold) of issues or attachments vanish in a single day, fire a high-priority Slack/Teams/email alert immediately.
4. **SHA-256 Content-Addressed Attachment Deduplication:** Store attachments once by content hash (`blobs/sha256/<ab>/<hash>`). Daily backups never re-upload unchanged attachments—cutting customer S3 storage bills by 70–90% and speeding up incremental backups by 10x.
5. **1-Click SOC 2 / ISO 27001 Backup Verification PDF:** Generate a clean, auditor-ready PDF certificate showing backup schedule, 90-day success rate, S3 bucket encryption/versioning status, last restore-test timestamp, and SHA-256 manifest checksums.
6. **Zero-Lock-In Portable Archive Format:** Every snapshot is stored in open, human-readable **JSONL + standard attachment files** in the customer's S3 bucket with a `README.txt` index. Even if the customer uninstalls VaultS3 years later, they can still read 100% of their data.
7. **Fair, Transparent Pricing (70–75% Below Incumbents):** Free up to 10 users, **\$1.00/u/mo** (11–100u), **\$0.80/u/mo** (101–250u), **\$0.60/u/mo** (251–500u), annual = 10 months. BYO-S3 + custom retention + granular restore + SOC 2 PDF all included on the single base tier—no artificial "Advanced" upsell wall.

---

## 4. Technical Architecture (Atlassian Forge + Forge Remote)

### 4.1 Why Hybrid Forge + Forge Remote?

Atlassian Forge's hosted functions have strict execution timeouts and memory limits, which cannot stream 50,000 Jira issues and 20GB of attachments. We use **Atlassian Forge** for the native Jira Admin UI, Marketplace licensing, OAuth/scopes, and scheduled triggers, paired with a lightweight **Forge Remote** backend worker for heavy streaming I/O.

### 4.2 Recommended Tech Stack

* **Forge App (Frontend + Bridge):** TypeScript, Atlassian Forge CLI (`@forge/cli`), Forge UI Kit 2 (or Custom UI with React + Atlaskit Design System for the visual diff viewer and onboarding wizard).
* **Forge Remote API & Worker:** Node.js 22 + TypeScript + Fastify (API) + **BullMQ + Redis** (durable job queues, rate-limit-aware retries, resumable checkpoints).
* **Metadata Database:** PostgreSQL 16 (Prisma or Drizzle ORM) — stores tenant configs, schedules, run history, manifest pointers, and audit logs (**zero customer Jira payloads**).
* **Storage Drivers:** Unified `StorageAdapter` interface with three implementations:
  * `AwsS3Adapter` (`@aws-sdk/client-s3` + `@aws-sdk/client-sts` `AssumeRole` with `ExternalId`, multipart streaming upload).
  * `CloudflareR2Adapter` (S3-compatible endpoint with encrypted access keys via KMS/AES-256-GCM).
  * `AzureBlobAdapter` (`@azure/storage-blob` with SAS / Service Principal).
* **PDF Generation:** `@react-pdf/renderer` or `pdfkit` inside the Node.js worker for instant, lightweight SOC 2 Verification PDFs (no headless browser needed).
* **Hosting (Low Fixed Cost \~\$30–\$70/mo):** Fly.io or Railway (2 worker instances + managed Postgres + Redis).

### 4.3 Zero-Data-Custody Data Flow

1. Forge scheduled trigger (or Admin UI "Run Now") sends an authenticated request to Forge Remote with Atlassian's `appSystemToken` + Forge Invocation Token (FIT).
2. Forge Remote verifies the FIT signature via Atlassian JWKS, extracts `cloudId`, and enqueues a `backup_run` job in BullMQ.
3. Worker calls AWS STS `AssumeRole` using the tenant's `roleArn` + `externalId` to get short-lived (1-hour) S3 credentials.
4. Worker streams Jira data via REST API v3 directly through memory into gzipped JSONL chunks and content-addressed S3 blobs (`PutObject` / `CreateMultipartUpload`).
5. Worker writes only summary counts, duration, and the S3 `manifest.json` key + SHA-256 hash back to PostgreSQL, runs Anomaly Guard checks, and dispatches alerts if needed.

---

## 5. Atlassian Forge `manifest.yml` Blueprint

```yaml
modules:
  jira:adminPage:
    - key: vaults3-admin-page
      title: VaultS3 Backup & Restore
      resource: admin-ui
      resolver:
        function: ui-resolver
  function:
    - key: ui-resolver
      handler: index.handler
    - key: scheduled-backup-trigger
      handler: scheduler.run
  scheduledTrigger:
    - key: hourly-schedule-dispatcher
      function: scheduled-backup-trigger
      interval: hour

remotes:
  - key: vaults3-worker-backend
    baseUrl: https://api.vaults3.app
    operations:
      - compute
      - fetch
    auth:
      appSystemToken:
        enabled: true

resources:
  - key: admin-ui
    path: static/admin-ui/build

permissions:
  scopes:
    - read:jira-work
    - write:jira-work
    - read:jira-user
    - manage:jira-project
    - manage:jira-configuration
    - read:sprint:jira-software
    - write:sprint:jira-software
    - read:board-scope:jira-software
    - storage:app
  external:
    fetch:
      backend:
        - remote: vaults3-worker-backend

app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/<REPLACE_WITH_FORGE_APP_ID>
```

> **Note for Antigravity:** Verify exact Forge Remote `appSystemToken` + `asApp().requestJira()` token exchange against Atlassian's live [Forge Remote Essentials docs](https://developer.atlassian.com/platform/forge/remote/essentials/) during Week 1 scaffolding.

---

## 6. PostgreSQL Metadata Schema (Zero Customer Payloads)

```sql
CREATE TABLE tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cloud_id TEXT UNIQUE NOT NULL,
  site_url TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'free', -- free | standard | annual | partner_nfr
  licensed_users INT NOT NULL DEFAULT 10,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE storage_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, -- 'aws_s3' | 'cloudflare_r2' | 'azure_blob'
  bucket_name TEXT NOT NULL,
  region TEXT,
  prefix TEXT NOT NULL DEFAULT 'vaults3-jira/',
  aws_role_arn TEXT,
  aws_external_id TEXT NOT NULL, -- cryptographically random per tenant
  encrypted_secret_blob BYTEA,   -- only for R2/Azure; NULL for AWS STS AssumeRole
  encryption_verified BOOLEAN NOT NULL DEFAULT false,
  versioning_verified BOOLEAN NOT NULL DEFAULT false,
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE backup_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  cron_expression TEXT NOT NULL DEFAULT '0 2 * * *', -- daily 02:00 UTC
  timezone TEXT NOT NULL DEFAULT 'UTC',
  project_filter JSONB NOT NULL DEFAULT '[]', -- empty = all projects
  include_attachments BOOLEAN NOT NULL DEFAULT true,
  anomaly_drop_threshold_pct NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE backup_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL, -- 'scheduled' | 'manual'
  status TEXT NOT NULL, -- 'queued' | 'running' | 'completed' | 'partial' | 'failed'
  s3_manifest_key TEXT,
  manifest_sha256 TEXT,
  projects_count INT NOT NULL DEFAULT 0,
  issues_count INT NOT NULL DEFAULT 0,
  attachments_new_count INT NOT NULL DEFAULT 0,
  attachments_deduped_count INT NOT NULL DEFAULT 0,
  bytes_uploaded BIGINT NOT NULL DEFAULT 0,
  anomaly_triggered BOOLEAN NOT NULL DEFAULT false,
  error_summary TEXT,
  checkpoint_json JSONB, -- resumable cursor for long runs
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE restore_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_run_id UUID NOT NULL REFERENCES backup_runs(id),
  mode TEXT NOT NULL, -- 'dry_run' | 'execute'
  scope_type TEXT NOT NULL, -- 'single_issue' | 'jql_batch' | 'project'
  target_project_key TEXT,
  dry_run_diff_summary JSONB, -- counts + warnings only (no raw PII)
  status TEXT NOT NULL,
  items_restored INT NOT NULL DEFAULT 0,
  items_failed INT NOT NULL DEFAULT 0,
  created_by_account_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE alert_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL, -- 'slack' | 'teams' | 'email' | 'webhook'
  target_encrypted BYTEA NOT NULL,
  notify_on_success BOOLEAN NOT NULL DEFAULT false,
  notify_on_failure BOOLEAN NOT NULL DEFAULT true,
  notify_on_anomaly BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 7. Jira REST API v3 Backup & Restore Engine Spec

### 7.1 High-Throughput 2026 Backup Crawler

1. **Metadata Phase:** Fetch and save `projects`, `issuetypes`, `fields` (including custom field definitions), `priorities`, `statuses`, `resolutions`, `issueLinkTypes`, `boards`, and `sprints`.
2. **Progress Estimation:** Call `POST /rest/api/3/search/approximate-count` per project so the Admin UI displays an accurate progress bar.
3. **Stage 1 — ID Enumeration (Enhanced JQL API):**
   * For each project, run bounded, project-scoped JQL:
     * Full run: `project = "PROJ" ORDER BY id ASC`
     * Incremental run: `project = "PROJ" AND updated >= "<last_success_minus_5m>" ORDER BY id ASC`
   * Endpoint: `POST /rest/api/3/search/jql` with `fields: ["id"]`, `maxResults: 5000`, paginating via `nextPageToken` until absent.
   * **Infinite-loop safeguard:** Track seen `nextPageToken` values in a `Set` per project; abort and alert if a token repeats.
4. **Stage 2 — Parallel Hydration:**
   * Group issue IDs into batches of 100 and call `POST /rest/api/3/issue/bulkfetch` (concurrency cap = 4 per tenant, dynamically reduced on `429`).
   * For any issue with `comment.total > 20` or `changelog.total > 20`, paginate `/rest/api/3/issue/{id}/comment` and `/rest/api/3/issue/{id}/changelog`.
5. **Stage 3 — Deduplicated Attachment Streaming:**
   * Check an in-memory/S3 bloom index of `attachmentId -> sha256`.
   * Stream new attachments from Jira's `content` URL directly through a SHA-256 `Transform` stream into S3 `blobs/sha256/<first2>/<sha256>` (skipping upload if object already exists via `HeadObject`).
6. **Rate-Limit Backoff:** Honor `Retry-After` headers strictly on `429` and `503` responses with exponential jitter and per-tenant token bucket limiting.

### 7.2 Portable S3 Bucket Layout (Zero Vendor Lock-In)

```text
<prefix>/
  README.txt                           # Human-readable recovery guide
  blobs/
    sha256/<ab>/<sha256>               # Deduplicated raw attachment files
  snapshots/
    2027-04-01T02-00-00Z_<run_id>/
      manifest.json                    # Snapshot checksums, counts, schema version
      metadata/
        projects.json
        fields.json
        issuetypes.json
        boards_sprints.json
      projects/
        <PROJECT_KEY>/
          issues.jsonl.gz              # Full issue records (1 JSON object per line)
          comments.jsonl.gz
          worklogs.jsonl.gz
          changelogs.jsonl.gz
          attachments_index.json       # Maps issueKey + filename -> sha256 blob key
```

### 7.3 Topologically Ordered Granular Restore Engine

Always run **Mode 1 (`dry_run`)** first, present the visual diff and field/user warnings, and only execute writes after explicit admin confirmation.

**Restore Execution Order (strict dependency graph):**

1. **Project & Schema Check:** Verify target project exists (or create/prompt to map to a new "Restored" project); map custom field IDs by name+type if restoring across sites or after field recreation.
2. **Pass 1 — Epics & Top-Level Parents:** Create/update Epics first; store `oldIssueKey -> newIssueKey` mapping table.
3. **Pass 2 — Standard Issues (Stories, Tasks, Bugs):** Create/update with remapped `parent` Epic references and fallback assignee if original user is deactivated.
4. **Pass 3 — Subtasks:** Create/update with remapped `parent` Issue IDs.
5. **Pass 4 — Issue Links & Remote Links:** Re-link issues using the `oldIssueKey -> newIssueKey` map.
6. **Pass 5 — Comments & Worklogs:** Re-post comments (prepending original author + timestamp banner since Jira Cloud REST API attributes new comments to the app user) and restore worklogs.
7. **Pass 6 — Attachments:** Stream blobs from `blobs/sha256/...` back to `/rest/api/3/issue/{newKey}/attachments` with `X-Atlassian-Token: no-check`.
8. **Pass 7 — Sprint Assignment:** Re-assign issues to active/future sprints where applicable (log closed-sprint historical note in audit report).

---

## 8. 1-Click Customer AWS S3 CloudFormation Template

Host this template on a public S3 URL and link directly to AWS Console Quick-Create (`https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?templateURL=...&param_ExternalId=<tenant_external_id>`).

```yaml
AWSTemplateFormatVersion: '2010-09-09'
Description: VaultS3 Zero-Trust BYO-S3 Backup Bucket & Least-Privilege IAM Role for Jira Cloud

Parameters:
  VaultS3AwsAccountId:
    Type: String
    Description: VaultS3 production AWS Account ID
  ExternalId:
    Type: String
    Description: Unique per-tenant ExternalId generated by VaultS3
  BucketName:
    Type: String
    Description: Globally unique S3 bucket name for your Jira backups
  RetentionDays:
    Type: Number
    Default: 365
    Description: Days to retain noncurrent backup versions (0 = forever)

Resources:
  JiraBackupBucket:
    Type: AWS::S3::Bucket
    Properties:
      BucketName: !Ref BucketName
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault:
              SSEAlgorithm: AES256
      VersioningConfiguration:
        Status: Enabled
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      LifecycleConfiguration:
        Rules:
          - Id: ArchiveOldSnapshots
            Status: Enabled
            Transitions:
              - StorageClass: STANDARD_IA
                TransitionInDays: 30
              - StorageClass: GLACIER_IR
                TransitionInDays: 90

  VaultS3BackupRole:
    Type: AWS::IAM::Role
    Properties:
      RoleName: !Sub 'VaultS3-JiraBackupRole-${AWS::StackName}'
      AssumeRolePolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Effect: Allow
            Principal:
              AWS: !Sub 'arn:aws:iam::${VaultS3AwsAccountId}:root'
            Action: sts:AssumeRole
            Condition:
              StringEquals:
                sts:ExternalId: !Ref ExternalId
      Policies:
        - PolicyName: VaultS3ScopedBucketAccess
          PolicyDocument:
            Version: '2012-10-17'
            Statement:
              - Effect: Allow
                Action:
                  - s3:ListBucket
                  - s3:GetBucketVersioning
                  - s3:GetEncryptionConfiguration
                Resource: !GetAtt JiraBackupBucket.Arn
              - Effect: Allow
                Action:
                  - s3:PutObject
                  - s3:GetObject
                  - s3:HeadObject
                Resource: !Sub '${JiraBackupBucket.Arn}/*'

Outputs:
  RoleArn:
    Description: Paste this Role ARN into VaultS3 inside Jira Admin
    Value: !GetAtt VaultS3BackupRole.Arn
  BucketName:
    Description: Paste this Bucket Name into VaultS3 inside Jira Admin
    Value: !Ref JiraBackupBucket
```

> **Security Note:** Notice `s3:DeleteObject` is intentionally **omitted** from the IAM Role policy—even if VaultS3 were ever compromised, an attacker **cannot delete** customer backups in S3. Retention is handled strictly by the customer's own S3 Lifecycle policy.

---

## 9. UX & Product Polish Principles

1. **3-Minute Setup Wizard:** Step 1: Click *"Launch AWS CloudFormation"* (or pick Cloudflare R2 / Azure Blob). Step 2: Paste `RoleArn` + `BucketName` → click *"Verify Connection"* (instantly checks encryption, versioning, and write permission with green checkmarks). Step 3: Click *"Run First Backup"*.
2. **Clean Executive Overview Screen:** Four KPI cards (`Last Backup Status`, `Total Protected Issues`, `Storage Deduplication Saved`, `30-Day Health %`), a visual timeline of daily snapshots, and a single prominent **"Download SOC 2 Proof PDF"** button.
3. **Human-Readable Restore Diff:** Never dump raw JSON on an admin. Show a clean table of `Field | Snapshot Value | Current Live Value` with checkboxes so admins can restore one accidental description wipe in 10 seconds.

---

## 10. Pricing, Revenue Potential & ₹0-Ad GTM

### 10.1 Pricing (Atlassian Marketplace Native Billing)

* **Free:** Up to 10 Jira users (full features, drives installs & 5-star reviews).
* **11–100 users:** **\$1.00 / user / month** (\$100/mo at 100 users vs. Rewind \$400–\$520/mo).
* **101–250 users:** **\$0.80 / user / month**.
* **251–500 users:** **\$0.60 / user / month**.
* **Annual Plan:** 10 months price (2 months free).

### 10.2 Revenue Trajectory (Pre-Tax, ₹92.86/USD, 0% Forge Cut up to \$1M)

* **Year 1 (Apr–Dec 2027):** 25–35 paying orgs (\~\$110 blended ARPA) → **₹13L–₹20L collected**, exiting Dec 2027 at \~**₹40L ARR**.
* **Year 2 (2028 — Add Confluence Cloud BYO-S3 Bundle):** 80–120 paying orgs (\~\$180 blended ARPA) → **₹1.4 Cr – ₹2.4 Cr/yr**.
* **Year 3 (2029 — Add JSM Assets + Bitbucket Cloud):** 180–250 orgs (\~\$230 blended ARPA) → **₹4.0 Cr – ₹6.4 Cr/yr** (or \$1.5M–\$3.0M+ strategic exit).

### 10.3 ₹0-Ad Distribution Plan

1. **Marketplace SEO:** Target exact high-intent keywords: `BYOS`, `S3 Backup`, `Jira Standard Backup`, `Granular Restore`, `SOC 2 Backup`.
2. **Atlassian Solution Partners:** Offer free NFR (not-for-resale) licenses to 15–20 small Atlassian consultancies managing 10–50 SMB Jira Cloud sites whose clients refuse to pay \$400/mo for Rewind.
3. **Helpful Community Answers:** Publish an open-source AWS S3 Jira Backup IAM guide and answer active Jira Standard backup / March 2026 `403` Backup API threads on Atlassian Community and `r/jira`.

---

## 11. 12-Week Solo Build Roadmap (Jan 1 – Mar 31, 2027)

### Pre-Day-1 Checks (Verify Before Writing Production Code)

* \[ \] Confirm exact Atlassian Partner Portal India bank wire / Hyperwallet FX deduction %.
* \[ \] Confirm Forge 2027 compute quotas and Forge Remote `appSystemToken` auth flow in a hello-world app.
* \[ \] Create a free Atlassian Developer Jira Cloud sandbox with 2 test projects, 100 sample issues, epics, subtasks, links, and attachments.

### Execution Sprints

* **Weeks 1–2 (Foundation):** Scaffold Forge app + Forge Remote Fastify/BullMQ/Postgres backend; verify FIT JWT auth + `cloudId` tenant isolation; deploy dev pipeline on Fly.io/Railway.
* **Weeks 3–4 (3-Minute BYOS Onboarding):** Build AWS CloudFormation template + `AwsS3Adapter` (`AssumeRole` + `ExternalId` + encryption/versioning verifier) + `CloudflareR2Adapter` + `AzureBlobAdapter` + Admin Setup Wizard UI.
* **Weeks 5–6 (2026 Backup Engine):** Implement two-stage crawler (`POST /rest/api/3/search/jql` + parallel `bulkfetch`), >20 comment/changelog pagination, SHA-256 deduplicated attachment streaming, `429` backoff, and resumable checkpoints.
* **Weeks 7–8 (Snapshot Browser & Anomaly Guard):** Build in-app snapshot timeline, issue search, Mass-Deletion Anomaly Guard (>5% drop alert), and Slack/Teams/Email/Webhook alerts.
* **Weeks 9–10 (Granular Restore + Dry-Run Diff):** Build the 7-pass topological restore engine with side-by-side visual Dry-Run Diff Preview, user/field fallback mapping, and single-issue + JQL-batch + full-project restore.
* **Week 11 (SOC 2 Proof PDF & Hardening):** Build 1-click SOC 2 / ISO 27001 Verification PDF generator, load-test on a 10,000-issue test Jira instance, and verify zero PII in logs/DB.
* **Week 12 (Marketplace Submission & Beta):** Write Trust/Privacy/Security docs, complete Atlassian Marketplace security review & billing setup, onboard 3–5 beta Jira Standard admins, and launch **April 1, 2027**.