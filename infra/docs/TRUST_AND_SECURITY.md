# VaultS3 Trust & Security Overview

**Last Updated:** December 25, 2026  
**Product:** VaultS3 — BYO-S3 Backup & Granular Restore for Jira Cloud

## 1. Zero Customer Data Custody

VaultS3 is engineered so **we never store your Jira backup data**.

- Issue records, descriptions, comments, worklogs, changelogs, and attachments stream directly through memory from Atlassian Jira Cloud REST API v3 into **your own storage bucket** (AWS S3, Cloudflare R2, or Azure Blob Storage).
- VaultS3's PostgreSQL database stores **only operational metadata**: tenant `cloudId`, site URL, storage connection configuration, schedule settings, job run status/counts, snapshot manifest keys, SHA-256 checksums, and audit logs.
- Zero customer Jira payloads are persisted to VaultS3 disks, Redis queues, databases, or vendor-owned S3 buckets.
- Logs never record Jira issue bodies, comments, attachment contents, OAuth/FIT tokens, or presigned URLs.

## 2. Least-Privilege BYO-S3 Access (No Delete Permission)

For AWS S3, VaultS3 uses cross-account **IAM Role Assumption (`sts:AssumeRole`)** protected by a cryptographically random per-tenant **`ExternalId`** (`vs3_...`). We never ask for or accept static AWS root/IAM access keys.

Our CloudFormation and Terraform templates grant only:
- Bucket-level: `s3:ListBucket`, `s3:GetBucketVersioning`, `s3:GetEncryptionConfiguration`
- Object-level: `s3:PutObject`, `s3:GetObject` (read/write backups and restore verification)

**No delete permissions are granted.** Even in a worst-case compromise scenario, VaultS3 cannot delete customer backups. Retention is controlled solely by your own bucket lifecycle rules.

## 3. Encryption & Secrets Protection

- **In transit:** All traffic between Jira Cloud, Atlassian Forge, VaultS3 Forge Remote workers, and customer storage uses TLS 1.2+.
- **At rest in your bucket:** Templates enforce server-side encryption (`AES256`), versioning (`Enabled`), and full Public Access Block (`true` on all four settings).
- **Encrypted integration secrets:** Optional Cloudflare R2 keys, Azure Blob credentials, and alert channel targets (Slack/Teams/email/webhook) are encrypted using **AES-256-GCM** with a 12-byte random IV and 16-byte authentication tag prior to database storage, and decrypted strictly in memory when used.

## 4. Tenant Isolation & Authentication

- **Dual Verified Auth:** Every Forge Remote API request verifies either Atlassian's **Forge Invocation Token (FIT JWT)** against Atlassian's public JWKS or a **Clerk B2B Organization JWT** using asymmetric-only algorithms (`RS256`/`RS384`/`RS512`/`ES256`/`ES384`/`ES512`) with strict issuer, audience/`azp`, expiry, and `org_id` checks.
- **Database-Level Hardening (Supabase RLS):** Every PostgreSQL table has `ENABLE` and `FORCE ROW LEVEL SECURITY`, zero privileges granted to `anon`/`authenticated`/`PUBLIC`, PostgREST Data API disabled, and pinned `search_path = ''` on all functions.
- **RBAC & Instant Session Revocation:** Least-privilege roles (`owner`, `admin`, `operator`, `viewer`) with anti-escalation checks, last-owner protection triggers, Svix HMAC-SHA256 webhook verification (5-minute replay window), and server-side session revocation that blocks revoked JWTs immediately before `exp`.
- **Zero Raw IPs / Tokens:** Client IPs are stored only as keyed HMAC-SHA256 hashes; raw JWTs and cloud credentials are never stored or logged.
- **Append-Only Audit Logs:** Protected by both PostgreSQL privilege revocation (`REVOKE UPDATE, DELETE, TRUNCATE`) and a `BEFORE UPDATE/DELETE` trigger.
- Every database query and background job is strictly scoped by verified `tenantId`. Cross-tenant access attempts fail closed and return `401`/`403`/`404`.

## 5. Safe Granular Restore & Ransomware Protection

- **Dry-Run First:** Restores require a deterministic field-level Dry-Run Diff Preview and explicit administrator confirmation before any Jira write call is executed.
- **Mass-Deletion Anomaly Guard:** Compares each backup run against the previous baseline and alerts immediately when issue or attachment counts drop beyond your configured threshold (default 5%).
- **SSRF Protection:** Outbound alert webhooks enforce HTTPS and block loopback, link-local metadata, and private RFC 1918 IP ranges.

## 6. Zero Vendor Lock-In

Snapshots are written in an open, portable format (`manifest.json`, gzipped JSONL files, SHA-256 deduplicated attachment blobs, and a human-readable `README.txt` recovery guide). Your data remains 100% readable even if you uninstall VaultS3.

## 7. Security Contact

To report a security vulnerability or request our latest architecture questionnaire, contact **security@vaults3.app**.
