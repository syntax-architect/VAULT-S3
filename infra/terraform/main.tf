terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.0"
    }
  }
}

resource "aws_s3_bucket" "jira_backup" {
  bucket = var.bucket_name

  tags = merge(
    {
      ManagedBy = "terraform"
      Product   = "VaultS3"
      Purpose   = "Jira Cloud BYO-S3 Backup"
    },
    var.tags
  )
}

resource "aws_s3_bucket_server_side_encryption_configuration" "jira_backup" {
  bucket = aws_s3_bucket.jira_backup.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "jira_backup" {
  bucket = aws_s3_bucket.jira_backup.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "jira_backup" {
  bucket = aws_s3_bucket.jira_backup.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "jira_backup" {
  bucket = aws_s3_bucket.jira_backup.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

data "aws_iam_policy_document" "enforce_tls_only" {
  statement {
    sid     = "EnforceTLSOnly"
    effect  = "Deny"
    actions = ["s3:*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    resources = [
      aws_s3_bucket.jira_backup.arn,
      "${aws_s3_bucket.jira_backup.arn}/*",
    ]

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "enforce_tls_only" {
  bucket = aws_s3_bucket.jira_backup.id
  policy = data.aws_iam_policy_document.enforce_tls_only.json
}

resource "aws_s3_bucket_lifecycle_configuration" "jira_backup" {
  bucket = aws_s3_bucket.jira_backup.id

  rule {
    id     = "AbortIncompleteMultipartUploads"
    status = "Enabled"

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  rule {
    id     = "ArchiveOldSnapshots"
    status = "Enabled"

    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }

    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }

    dynamic "noncurrent_version_expiration" {
      for_each = var.retention_days > 0 ? [var.retention_days] : []
      content {
        noncurrent_days = noncurrent_version_expiration.value
      }
    }
  }
}

data "aws_iam_policy_document" "vaults3_assume_role" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${var.vaults3_aws_account_id}:root"]
    }

    condition {
      test     = "StringEquals"
      variable = "sts:ExternalId"
      values   = [var.external_id]
    }
  }
}

resource "aws_iam_role" "vaults3_backup_role" {
  name               = "VaultS3-JiraBackupRole-${var.role_name_suffix}"
  assume_role_policy = data.aws_iam_policy_document.vaults3_assume_role.json

  tags = merge(
    {
      ManagedBy = "terraform"
      Product   = "VaultS3"
      Purpose   = "Jira Cloud BYO-S3 Backup"
    },
    var.tags
  )
}

# Security guarantee: delete permissions are intentionally omitted so VaultS3
# can never delete customer snapshots or attachment blobs.
data "aws_iam_policy_document" "vaults3_scoped_bucket_access" {
  statement {
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetBucketVersioning",
      "s3:GetEncryptionConfiguration",
      "s3:GetBucketObjectLockConfiguration",
    ]
    resources = [aws_s3_bucket.jira_backup.arn]
  }

  statement {
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:GetObject",
    ]
    resources = ["${aws_s3_bucket.jira_backup.arn}/*"]
  }
}

resource "aws_iam_role_policy" "vaults3_scoped_bucket_access" {
  name   = "VaultS3ScopedBucketAccess"
  role   = aws_iam_role.vaults3_backup_role.id
  policy = data.aws_iam_policy_document.vaults3_scoped_bucket_access.json
}
