# Secrets live in SSM Parameter Store as SecureStrings; Ansible writes them into the server's .env.
# The generated values are ephemeral and written through write-only attributes, so they are never
# stored in the Terraform state or plan.
#
# GEMINI_API_KEY is not generated here: put it in by hand (see README).

locals {
  parameter_prefix = "/${local.name}/production"
}

ephemeral "random_password" "jwt_secret_key" {
  length  = 64
  special = false
}

# Letters and digits only, because the passwords are embedded in database URLs.
ephemeral "random_password" "postgres_password" {
  length  = 40
  special = false
}

ephemeral "random_password" "mongo_password" {
  length  = 40
  special = false
}

resource "aws_ssm_parameter" "jwt_secret_key" {
  name             = "${local.parameter_prefix}/JWT_SECRET_KEY"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.jwt_secret_key.result
  value_wo_version = var.secrets_version
}

resource "aws_ssm_parameter" "postgres_password" {
  name             = "${local.parameter_prefix}/POSTGRES_PASSWORD"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.postgres_password.result
  value_wo_version = 1 # PostgreSQL keeps its first password; never regenerate this one.
}

resource "aws_ssm_parameter" "mongo_password" {
  name             = "${local.parameter_prefix}/MONGO_PASSWORD"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.mongo_password.result
  value_wo_version = 1 # MongoDB keeps its first password too.
}
