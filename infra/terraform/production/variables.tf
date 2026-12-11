variable "region" {
  description = "AWS region for every resource."
  type        = string
  default     = "eu-west-2"
}

variable "instance_type" {
  description = "EC2 size. The stack uses about 2 GB of memory, mostly the two Java services."
  type        = string
  default     = "t3.medium"
}

variable "root_volume_gb" {
  description = "Root disk: the operating system and a swap file."
  type        = number
  default     = 20
}

variable "data_volume_gb" {
  description = "Separate disk for everything Docker stores (images and the database and certificate volumes); snapshotted daily."
  type        = number
  default     = 30
}

variable "snapshot_retention_days" {
  description = "How many daily snapshots of the data disk to keep."
  type        = number
  default     = 7
}

variable "protect_instance" {
  description = "Block accidental termination of the server. Set false before `terraform destroy`."
  type        = bool
  default     = true
}

variable "github_oidc_subject" {
  description = <<-EOT
    How GitHub names the repository in the `sub` claim of its OIDC tokens. This repository uses
    immutable subjects, `repo:<owner>@<owner id>/<name>@<repository id>`, which stay tied to it even if
    it is renamed. Read the value with
    `gh api repos/<owner>/<name>/actions/oidc/customization/sub --jq .sub_claim_prefix`.
  EOT
  type        = string
  default     = "repo:zakki-z@159003869/MarkSync@1425551299"

  validation {
    condition     = startswith(var.github_oidc_subject, "repo:")
    error_message = "github_oidc_subject is the claim prefix and starts with \"repo:\"."
  }
}

variable "github_environment" {
  description = "GitHub Actions environment allowed to assume the deploy role."
  type        = string
  default     = "production"
}

variable "create_github_oidc_provider" {
  description = "Create the account's GitHub OIDC provider. Set false if the account already has one."
  type        = bool
  default     = true
}

variable "secrets_version" {
  description = <<-EOT
    Bump to write newly generated JWT and database passwords to Parameter Store. Only the JWT key
    can be rotated this way: the databases keep the password they were created with.
  EOT
  type        = number
  default     = 1
}

variable "monthly_budget_usd" {
  description = "Monthly cost budget; alerts at 80% actual and 100% forecast."
  type        = number
  default     = 60
}

variable "budget_alert_email" {
  description = "Where budget alerts go. Leave null to skip the budget."
  type        = string
  default     = null
}
