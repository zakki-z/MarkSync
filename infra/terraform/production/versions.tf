terraform {
  # 1.11 adds write-only attributes, used so generated secrets never reach the state file.
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }

  # Bucket and region come from backend.hcl (see README): terraform init -backend-config=backend.hcl
  backend "s3" {
    key          = "production/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "marksync"
      Environment = "production"
      ManagedBy   = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name       = "marksync"
  account_id = data.aws_caller_identity.current.account_id
  # Instance and data volume must share an availability zone.
  az = data.aws_availability_zones.available.names[0]
}
