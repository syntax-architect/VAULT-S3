# VaultS3 BYO-S3 Terraform Module

Provisions an encrypted, versioned, private AWS S3 bucket and a least-privilege cross-account IAM Role for **VaultS3 Backup & Restore for Jira Cloud**.

## Security Guarantees

- **Zero static AWS keys:** Uses `sts:AssumeRole` with your tenant-specific `ExternalId`.
- **Immutable against VaultS3 deletion:** Delete permissions are intentionally omitted from the IAM policy; VaultS3 can never delete your backup snapshots or attachment blobs.
- **Encrypted & versioned:** Default SSE-S3 (`AES256`) encryption, bucket versioning enabled, and all four public access blocks enforced.
- **Cost-optimized retention:** Lifecycle transitions snapshots to `STANDARD_IA` at 30 days and `GLACIER_IR` at 90 days. Optional `retention_days` expires noncurrent versions (set `0` to retain forever).

## Usage

```hcl
module "vaults3_byos" {
  source = "./infra/terraform"

  vaults3_aws_account_id = "123456789012"
  external_id            = "vs3_<YOUR_UNIQUE_TENANT_EXTERNAL_ID>"
  bucket_name            = "acme-corp-jira-backups"
  role_name_suffix       = "acme-prod"
  retention_days         = 365
}

output "vaults3_role_arn" {
  value = module.vaults3_byos.role_arn
}
```

## Outputs

- `role_arn` — Paste into **VaultS3 → Storage Setup** in Jira Admin.
- `bucket_name` — Paste into **VaultS3 → Storage Setup** in Jira Admin.
- `bucket_arn` — ARN of the created S3 bucket.
