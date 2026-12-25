# VaultS3 Privacy Policy

**Effective Date:** December 25, 2026  
**Last Updated:** December 25, 2026  
**Product:** VaultS3 — Zero-Custody BYO-S3 Backup & Granular Restore for Jira Cloud  
**Operator:** `[YOUR LEGAL ENTITY NAME]` ("VaultS3", "we", "us", "our")  
**Privacy Contact:** `privacy@vaults3.app`

> **Plain-English Summary:** VaultS3 uses a **Zero Customer Data Custody** architecture. Your Jira issues, comments, worklogs, changelogs, and attachments stream through memory directly from Atlassian Jira Cloud into **your own cloud storage bucket** (AWS S3, Cloudflare R2, or Azure Blob Storage). We never store, sell, rent, advertise against, or train AI/ML models on your Jira content.

---

## 1. Scope & Roles

This Privacy Policy describes how VaultS3 collects, uses, stores, protects, and deletes personal data when you visit our website, install our Atlassian Marketplace app, or use our web console and APIs (collectively, the **"Services"**).

- **For Customer Jira Data:** VaultS3 acts solely as a **transient processor** streaming data directly to storage you own and control. You (the organization installing VaultS3) remain the **Data Controller** / **Business**.
- **For Account, Authentication & Billing Metadata:** VaultS3 acts as a **Data Controller** for administrative account metadata, B2B organization membership records, session telemetry, and support communications.

## 2. Information We Collect & Process

### A. Operational & Tenant Metadata (Stored in Supabase PostgreSQL)
To operate the Services, we store strictly minimal metadata:
- Atlassian tenant identifier (`cloudId`), site URL (`https://<site>.atlassian.net`), Clerk organization ID (`org_...`), subscription tier, and licensed user count.
- Storage connection configuration: provider (`aws_s3`, `cloudflare_r2`, `azure_blob`), bucket/container name, region, prefix, cross-account AWS IAM Role ARN, unique `ExternalId`, verification flags, and timestamps.
- Encrypted integration credentials: for Cloudflare R2 or Azure Blob only (never AWS S3 static keys), credentials are encrypted using **AES-256-GCM** before persistence.
- Backup schedule settings, run timestamps, statuses, aggregate counts (projects, issues, attachments, bytes uploaded), manifest object keys, SHA-256 manifest hashes, and resumable cursor metadata (IDs/timestamps only — no payloads).
- Granular restore job summary counts, status, and initiator account ID.
- Encrypted alert notification destinations (Slack, Microsoft Teams, email, or HTTPS webhook URL) using AES-256-GCM.
- Append-only security audit log entries containing action name, resource type/ID, non-PII summary metadata, and timestamp.

### B. B2B Authentication & Session Data (Processed via Clerk & Stored in Supabase)
When administrators and team members sign in via Clerk Organizations:
- Clerk user ID (`user_...`), organization ID (`org_...`), email address, display name, assigned RBAC role (`owner`, `admin`, `operator`, `viewer`), account status (`active`, `invited`, `suspended`), and last login timestamp.
- Active/revoked session records: external session reference ID, auth provider (`clerk` or `forge_fit`), session status, timestamps, revocation reason, truncated User-Agent string (max 180 chars, control characters stripped), and a **keyed HMAC-SHA256 hash** of the client IP address (`ip_hash`). **Raw IP addresses and raw JWTs are never stored.**

### C. Data We Strictly Do NOT Store or Collect
- Jira issue summaries, descriptions, custom field values, comments, worklogs, or changelogs.
- Jira attachment binaries.
- Unencrypted cloud credentials, static AWS IAM access keys, or raw Atlassian/Clerk JWT tokens.
- Payment card numbers (billing is processed solely by Atlassian Marketplace or your designated billing provider).
- Advertising identifiers, cross-site tracking pixels, or third-party behavioral analytics.

## 3. Legal Bases for Processing (GDPR / UK GDPR)

Where the EU GDPR or UK GDPR applies, we rely on:
1. **Performance of a Contract (Art. 6(1)(b)):** Executing scheduled/on-demand backups, dry-run previews, restores, alert notifications, and B2B access management requested by your organization.
2. **Legitimate Interests (Art. 6(1)(f)):** Security monitoring, session revocation, fraud/abuse prevention, rate limiting, and maintaining append-only audit logs.
3. **Legal Obligation (Art. 6(1)(c)):** Complying with tax, accounting, regulatory, or lawful disclosure obligations.
4. **Consent (Art. 6(1)(a)):** Where explicitly requested for optional communications.

## 4. How We Use Information

We use the metadata above solely to:
- Authenticate authorized B2B users and enforce role-based access control (RBAC).
- Stream scheduled and manual Jira backups directly to your designated bucket.
- Verify bucket encryption, versioning, and least-privilege no-delete permissions.
- Run Mass-Deletion Anomaly Guard checks and deliver alerts you configure.
- Generate SOC 2 / ISO 27001 backup verification PDFs containing metadata and SHA-256 checksums.
- Immediately revoke compromised or offboarded sessions.
- Provide customer support and respond to legal or security requests.

We **never** sell personal information, share it for cross-context behavioral advertising, or use customer data to train artificial intelligence models.

## 5. Sub-Processors & International Transfers

We engage a minimal set of vetted infrastructure sub-processors listed in our [Data Processing Addendum (Annex III)](./DATA_PROCESSING_ADDENDUM.md), including Atlassian Forge, Clerk, Supabase (PostgreSQL), and Fly.io (compute & Redis). For international data transfers outside the EEA/UK/Switzerland, we rely on the **EU Standard Contractual Clauses (SCCs)**, **UK International Data Transfer Addendum (IDTA)**, and applicable Data Privacy Framework certifications where maintained by our sub-processors.

## 6. Security Measures

VaultS3 protects metadata with:
- TLS 1.2+ encryption in transit on all endpoints and database connections (`sslmode=require`).
- AES-256-GCM authenticated encryption at rest for R2/Azure credentials and alert targets.
- Forced PostgreSQL **Row-Level Security (RLS)** on every Supabase table, zero privileges granted to `anon`/`authenticated`/`PUBLIC` roles, and PostgREST Data API disabled.
- Asymmetric JWKS JWT verification (`RS256`/`ES256`), constant-time Svix HMAC webhook verification with replay protection, and server-side session revocation before token expiry.
- Immutable append-only `audit_logs` protected by database triggers.

See [TRUST_AND_SECURITY.md](./TRUST_AND_SECURITY.md) for full details.

## 7. Data Retention & Deletion

| Data Category | Retention Period | Deletion Method |
|---|---|---|
| **Jira backups & attachments** | Controlled exclusively by your bucket lifecycle rules | Uninstalling VaultS3 **never** deletes your backups |
| **Tenant & storage metadata** | Duration of active subscription / installation | Permanently deleted within **30 days** of uninstall or written request |
| **Organization members & session records** | Duration of account + up to 90 days for revoked session logs | Purged on org deletion or verified erasure request |
| **Security audit logs** | Up to **12 months** (or longer if required by law) | Automated expiry / tenant purge upon verified legal deletion |
| **Webhook replay ledger** | Up to **30 days** | Automated purge |

## 8. Your Privacy Rights

Depending on your jurisdiction (**GDPR, UK GDPR, CCPA/CPRA, India DPDP Act 2023, and comparable laws**), you may have the right to:
- **Access** a copy of your personal data and metadata we hold.
- **Rectify** inaccurate account or profile information (or update directly in Clerk).
- **Erase / Delete** your personal data (subject to legal retention requirements).
- **Restrict or Object** to certain processing activities.
- **Data Portability** (your Jira backups are already stored in open, portable `manifest.json` + gzipped JSONL format inside your own bucket).
- **Withdraw Consent** where processing relies on consent.
- **Non-Discrimination** for exercising statutory privacy rights.
- **Lodge a Complaint** with your local supervisory authority (e.g., EU DPA, UK ICO, California Privacy Protection Agency, or Data Protection Board of India).

To exercise any right, email **`privacy@vaults3.app`** with your organization name and Atlassian `cloudId` or Clerk `org_...` ID. We verify identity and respond within **30 days** (or shorter where mandated by law).

## 9. Children's Privacy

VaultS3 is a B2B enterprise software service and is not directed to individuals under 16 (or the applicable age of digital consent). We do not knowingly collect personal information from children.

## 10. Changes to This Policy

We may update this Privacy Policy as our Services or legal obligations evolve. Material changes will be notified via email to organization owners or in-app notice at least **15 days** before taking effect, and the "Last Updated" date above will be revised.

## 11. Contact & Data Protection Requests

- **Privacy & DSAR Requests:** `privacy@vaults3.app`
- **Security & Vulnerability Reports:** `security@vaults3.app`
- **Legal & DPA Execution:** `legal@vaults3.app`
- **Mailing Address:** `[YOUR LEGAL ENTITY NAME, STREET ADDRESS, CITY, POSTAL CODE, COUNTRY]`
