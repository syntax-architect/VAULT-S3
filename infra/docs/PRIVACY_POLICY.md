# VaultS3 Privacy Policy

**Effective Date:** December 25, 2026  
**Product:** VaultS3 — BYO-S3 Backup & Granular Restore for Jira Cloud

## 1. Summary

VaultS3 follows a **Zero Customer Data Custody** model. Your Jira issues, comments, attachments, and user content are backed up directly into storage that **you own and control** (AWS S3, Cloudflare R2, or Azure Blob Storage). We do not copy, sell, train models on, or retain your Jira backup contents.

## 2. Information We Process

### Metadata Stored by VaultS3
To operate the app, VaultS3 stores only minimal operational metadata in PostgreSQL:
- Atlassian tenant identifier (`cloudId`), site URL, subscription tier, and licensed user count.
- Storage configuration: provider type, bucket/container name, region, prefix, IAM Role ARN, unique `ExternalId`, and encrypted credentials for R2/Azure (if selected).
- Backup schedules, run timestamps, statuses, aggregate counts (projects, issues, attachments, bytes), SHA-256 manifest hashes, and audit logs.
- Restore job summary counts and Atlassian account ID of the administrator who initiated the restore.
- Encrypted alert notification targets (Slack, Microsoft Teams, email, or HTTPS webhook URL).

### Data We Do NOT Store
- Jira issue summaries, descriptions, custom field values, comments, worklogs, or changelogs.
- Jira attachment binaries.
- Unencrypted cloud credentials or raw Atlassian authentication tokens.

## 3. How We Use Information

Metadata is used solely to:
- Execute scheduled and on-demand backups to your configured bucket.
- Verify bucket encryption, versioning, and write access.
- Detect mass-deletion anomalies and send alerts you configure.
- Generate SOC 2 / ISO 27001 backup verification PDFs containing operational metadata and checksums.
- Maintain audit trails for administrative actions.

## 4. Sub-Processors & Hosting

VaultS3's Forge Remote backend runs on **Fly.io** (managed compute, PostgreSQL, and Redis) with Atlassian Forge hosting the native Jira Admin UI. No customer Jira backup payload is stored with any sub-processor outside your own selected cloud storage provider.

## 5. Data Retention & Deletion

- **Customer backups:** Stored exclusively in your own bucket and governed by your retention policy. Uninstalling VaultS3 does not delete your backups.
- **Tenant metadata:** Retained while the app is installed. Upon app uninstallation or written deletion request, tenant metadata and encrypted credentials are permanently deleted within 30 days.

## 6. Contact & Privacy Requests

For data deletion, DPA requests, or privacy questions, contact **privacy@vaults3.app**.
