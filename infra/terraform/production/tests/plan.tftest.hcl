# Plans the stack against mocked providers, so it runs in CI without AWS credentials:
#   terraform init -backend=false && terraform test

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }

  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-west-2a", "eu-west-2b"] }
  }

  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }

  mock_data "aws_ssm_parameter" {
    defaults = { insecure_value = "ami-0123456789abcdef0" }
  }
}

# The real random provider runs here: it needs no credentials, and mocks cannot stand in for
# ephemeral resources.

run "server_is_locked_down" {
  command = plan

  assert {
    condition     = aws_instance.app.metadata_options[0].http_tokens == "required"
    error_message = "The instance must require IMDSv2."
  }

  assert {
    condition     = aws_instance.app.metadata_options[0].http_put_response_hop_limit == 1
    error_message = "Containers must not reach the instance metadata service."
  }

  assert {
    condition     = toset([for rule in aws_vpc_security_group_ingress_rule.web : rule.from_port]) == toset([80, 443])
    error_message = "Only ports 80 and 443 may be open; administration goes through SSM."
  }

  assert {
    condition     = aws_instance.app.root_block_device[0].encrypted && aws_ebs_volume.data.encrypted
    error_message = "Both disks must be encrypted."
  }

  assert {
    condition     = aws_ebs_volume.data.availability_zone == aws_subnet.public.availability_zone
    error_message = "The data disk must be in the server's availability zone."
  }
}

run "images_and_secrets" {
  command = plan

  assert {
    condition     = length(aws_ecr_repository.app) == 6
    error_message = "Every image in compose.prod.yaml needs a repository."
  }

  assert {
    condition     = alltrue([for repo in aws_ecr_repository.app : repo.image_tag_mutability == "IMMUTABLE"])
    error_message = "Image tags must never be overwritten."
  }

  assert {
    condition = alltrue([
      for p in [aws_ssm_parameter.jwt_secret_key, aws_ssm_parameter.postgres_password, aws_ssm_parameter.mongo_password] :
      p.type == "SecureString" && startswith(p.name, "/marksync/production/")
    ])
    error_message = "Secrets must be SecureStrings under /marksync/production/."
  }
}

run "budget_is_optional" {
  command = plan

  assert {
    condition     = length(aws_budgets_budget.monthly) == 0
    error_message = "No budget without an alert email."
  }
}

run "budget_with_email" {
  command = plan

  variables {
    budget_alert_email = "alerts@example.com"
  }

  assert {
    condition     = length(aws_budgets_budget.monthly) == 1
    error_message = "An alert email must create the budget."
  }
}

run "github_roles_trust_this_repository" {
  command = plan

  assert {
    condition = anytrue([
      for c in data.aws_iam_policy_document.github_assume["push"].statement[0].condition :
      c.variable == "token.actions.githubusercontent.com:sub"
      && toset(c.values) == toset(["repo:zakki-z@159003869/MarkSync@1425551299:ref:refs/heads/main"])
    ])
    error_message = "Only workflows on main may push images, using GitHub's immutable subject."
  }

  assert {
    condition = anytrue([
      for c in data.aws_iam_policy_document.github_assume["deploy"].statement[0].condition :
      c.variable == "token.actions.githubusercontent.com:sub"
      && toset(c.values) == toset(["repo:zakki-z@159003869/MarkSync@1425551299:environment:production"])
    ])
    error_message = "Only the production environment may deploy, using GitHub's immutable subject."
  }
}
