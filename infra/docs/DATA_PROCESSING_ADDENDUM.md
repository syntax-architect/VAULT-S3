# VaultS3 Data Processing Addendum (DPA) & Sub-Processors

**Effective Date:** December 25, 2026  
**Last Updated:** December 25, 2026  
**Contact:** `privacy@vaults3.app` | `legal@vaults3.app`

This Data Processing Addendum (**"DPA"**) forms part of the [VaultS3 Terms & Conditions](./TERMS_OF_SERVICE.md) between **`[YOUR LEGAL ENTITY NAME]`** (**"Processor"** / **"VaultS3"**) and the customer organization (**"Controller"** / **"Customer"**) to the extent VaultS3 processes Personal Data subject to EU GDPR, UK GDPR, Swiss FADP, CCPA/CPRA, or comparable data protection laws.

> To obtain a countersigned PDF copy for procurement or SOC 2 audits, email **`legal@vaults3.app`** with your legal entity name, billing address, and Atlassian `cloudId`.

---

## 1. Processing Instructions

VaultS3 processes Personal Data **strictly on documented instructions** from Customer—namely, to operate scheduled/manual backups directly to Customer's own bucket, run anomaly detection, perform Dry-Run-First restores requested by authorized admins, enforce B2B authentication/RBAC, and deliver configured alerts. VaultS3 will promptly notify Customer if any instruction appears to infringe applicable data protection law.

## 2. Confidentiality of Personnel

All VaultS3 personnel authorized to access systems that touch metadata are bound by written confidentiality agreements and least-privilege access controls.

## 3. Security Measures

VaultS3 implements and maintains the Technical and Organizational Measures (TOMs) specified in **Annex II** below.

## 4. Sub-Processors

Customer grants general written authorization for VaultS3 to engage the sub-processors listed in **Annex III**. VaultS3 will:
- Bind each sub-processor to written data protection terms no less protective than this DPA;
- Maintain responsibility for sub-processor performance; and
- Provide at least **15 days' advance notice** before authorizing a new sub-processor, allowing Customer to object on reasonable data protection grounds.

## 5. Personal Data Breach Notification

VaultS3 will notify Customer **without undue delay and no later than 72 hours** after confirming a Personal Data Breach affecting VaultS3-managed systems, including known facts, categories of affected metadata, mitigation steps, and a security point of contact. Because VaultS3 never stores Jira backup payloads, a breach of VaultS3 metadata does **not** expose Customer's Jira issues or attachments stored in Customer's own bucket.

## 6. Data Subject Requests & Audits

- **DSAR Assistance:** VaultS3 will reasonably assist Customer in responding to data subject requests concerning operational metadata or B2B account records.
- **Compliance Verification:** Upon reasonable written request (up to once per 12 months), VaultS3 will provide security documentation, architecture overviews, and audit evidence packages.

## 7. Return & Deletion on Termination

- **Backups:** Already reside exclusively in Customer's own storage bucket in open, portable format (`manifest.json` + gzipped JSONL + SHA-256 blobs).
- **Metadata:** Permanently deleted from VaultS3 databases within **30 days** following termination/uninstall or written deletion instruction.

## 8. International Data Transfers

Where Personal Data is transferred from the EEA, UK, or Switzerland to a country without an adequacy decision, the parties incorporate by reference:
- **EU Standard Contractual Clauses (Commission Implementing Decision (EU) 2021/914), Module Two (Controller-to-Processor)**;
- **UK International Data Transfer Addendum (IDTA)** issued by the UK ICO; and
- **Swiss FADP Addendum** adaptations as applicable.

## 9. CCPA / CPRA Service Provider Terms

Where the CCPA/CPRA applies, VaultS3 acts as a **Service Provider** and certifies that it will not: (a) "sell" or "share" Personal Information; (b) retain, use, or disclose Personal Information outside the direct business relationship; or (c) combine Personal Information with data from other sources except as permitted by law.

---

## Annex I — Details of Processing

- **Categories of Data Subjects:** Customer administrators, B2B team members, and (transiently in memory only during backup/restore streams) Jira Cloud users referenced in Customer's site.
- **Categories of Personal Data:**
  - *Persisted metadata:* Admin account IDs, Clerk B2B member emails/display names/roles, keyed HMAC-SHA256 IP hashes, truncated User-Agents, audit logs, encrypted alert targets.
  - *Transient stream only (never persisted by VaultS3):* Jira Cloud issue records, comments, worklogs, changelogs, and attachments routed directly into Customer's bucket.
- **Special Categories of Data:** Not intentionally collected; Customer controls all Jira content routed to its own bucket.
- **Duration:** Duration of the active subscription/installation plus up to 30 days for metadata deletion.

## Annex II — Technical & Organizational Measures (TOMs)

1. **Zero Data Custody:** In-memory streaming pipeline from Jira Cloud REST API v3 directly to Customer's bucket; zero Jira payloads written to VaultS3 disks, DB, or Redis.
2. **Encryption:** TLS 1.2+ in transit; AES-256-GCM authenticated encryption (12-byte IV, 16-byte tag) for stored R2/Azure credentials and alert targets; mandatory SSE-AES256 on Customer BYO-S3 templates.
3. **Database Hardening:** Supabase PostgreSQL with `ENABLE` + `FORCE ROW LEVEL SECURITY` on all tables, zero access for `anon`/`authenticated`/`PUBLIC`, PostgREST disabled, and immutable append-only `audit_logs` trigger.
4. **Access Control & Auth:** Clerk B2B Organizations with asymmetric JWKS verification (`RS256`/`ES256`), Atlassian Forge FIT JWT verification, least-privilege RBAC (`owner`/`admin`/`operator`/`viewer`), anti-escalation guards, and instant server-side session revocation.
5. **Network & Application Defense:** Strict CSP/HSTS/security headers, per-tenant sliding-window rate limiting, SSRF blocking on webhooks and Jira downloads, `.strict()` Zod schema validation, 1 MB body limits, and Svix HMAC replay protection.
6. **Least-Privilege Cloud Access:** Cross-account AWS IAM `sts:AssumeRole` with unique per-tenant `ExternalId` and **zero delete permissions** (`s3:DeleteObject` omitted).

## Annex III — Authorized Sub-Processors

| Sub-Processor | Purpose | Data Processed | Location / Region |
|---|---|---|---|
| **Atlassian Pty Ltd** (Forge) | Native Jira Cloud Admin UI hosting, FIT JWT issuance, scheduled triggers | Atlassian tenant `cloudId`, app invocation metadata | Atlassian Cloud global / customer-selected residency |
| **Clerk, Inc.** | B2B authentication, Organizations, SSO/MFA, session lifecycle & webhooks | Member email, display name, org ID, role, session metadata | United States (EU/global edge) |
| **Supabase, Inc.** | Managed PostgreSQL 16 metadata database (RLS-hardened) | Operational metadata, encrypted secrets, audit logs (**zero Jira payloads**) | Customer-selected project region |
| **Fly.io, Inc.** | Compute runtime for Forge Remote API, backup/restore workers, Redis queue | Transient in-memory stream during active jobs; queue job IDs (**zero Jira payloads persisted**) | Configured Fly.io region(s) |
| **Customer's Storage Provider** *(AWS S3 / Cloudflare R2 / Azure Blob)* | Destination bucket owned & controlled directly by Customer | Encrypted Jira backup snapshots & attachments | Controlled solely by Customer |

*Optional outbound alert destinations (Slack, Microsoft Teams, email, custom HTTPS webhook) are configured solely at Customer's election.*
