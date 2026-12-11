output "public_ip" {
  description = "Point the Cloudflare A record for marksync (DNS only) at this address."
  value       = aws_eip.app.public_ip
}

output "instance_id" {
  description = "Target for SSM sessions and Ansible."
  value       = aws_instance.app.id
}

output "data_volume_id" {
  description = "Ansible finds and mounts the data disk by this id."
  value       = aws_ebs_volume.data.id
}

output "ecr_registry" {
  description = "REGISTRY value for compose.prod.yaml."
  value       = "${local.account_id}.dkr.ecr.${var.region}.amazonaws.com"
}

output "github_push_role_arn" {
  description = "GitHub variable AWS_PUSH_ROLE_ARN: pushes images from the main branch."
  value       = aws_iam_role.github_push.arn
}

output "github_deploy_role_arn" {
  description = "GitHub variable AWS_DEPLOY_ROLE_ARN: deploys from the production environment."
  value       = aws_iam_role.github_deploy.arn
}

output "ssm_transfer_bucket" {
  description = "ansible_aws_ssm_bucket_name for the Ansible connection."
  value       = aws_s3_bucket.ssm_transfer.bucket
}

output "parameter_prefix" {
  description = "Where the server's secrets live in Parameter Store."
  value       = local.parameter_prefix
}
