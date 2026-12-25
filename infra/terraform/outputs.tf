output "role_arn" {
  description = "Paste this Role ARN into VaultS3 inside Jira Admin."
  value       = aws_iam_role.vaults3_backup_role.arn
}

output "bucket_name" {
  description = "Paste this Bucket Name into VaultS3 inside Jira Admin."
  value       = aws_s3_bucket.jira_backup.bucket
}

output "bucket_arn" {
  description = "ARN of the encrypted, versioned Jira backup S3 bucket."
  value       = aws_s3_bucket.jira_backup.arn
}
