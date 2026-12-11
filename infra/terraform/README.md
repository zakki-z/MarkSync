# AWS infrastructure (Terraform)

Creates everything MarkSync needs to run on one EC2 server. Ansible then installs Docker on it and
deploys `compose.yaml` with `compose.prod.yaml`.

| Folder | What it creates | State |
| --- | --- | --- |
| `bootstrap/` | The versioned, encrypted S3 bucket for Terraform state | Local, created once |
| `production/` | Everything below | In that S3 bucket, with S3 locking |

`production/` creates:

- **Network:** a VPC with one public subnet. The firewall allows only ports 80 and 443; there is no SSH.
- **Server:** Ubuntu 24.04 on `t3.medium` with a fixed public IP, IMDSv2 only, an encrypted root disk and a
  separate encrypted data disk for everything Docker stores, including the database and certificate volumes. The data disk is snapshotted
  daily and the snapshots are kept for 7 days.
- **Images:** six private ECR repositories with immutable tags and scanning on push.
- **Secrets:** `JWT_SECRET_KEY`, `POSTGRES_PASSWORD` and `MONGO_PASSWORD`, generated and stored as
  SecureStrings under `/marksync/production/`. Their values never appear in the plan or the state.
- **Access:** a server role (SSM, image pulls, its own secrets); two GitHub OIDC roles, one that builds on
  `main` use to push images and one that only the repository's `production` environment can use to
  deploy; and an S3 bucket Ansible uses to copy files over SSM.
- **Optional:** a monthly budget with email alerts.

Expect roughly USD 40–45 a month in `eu-west-2`, mostly the instance. Check the AWS pricing calculator.

## Before you start

1. Protect the account: MFA on the root user, then stop using root.
2. Create your own sign-in with IAM Identity Center and an administrator permission set, then sign in
   with `aws configure sso` and `aws sso login`. This gives temporary credentials; do not create access keys.
3. Install the tools: `brew install awscli hashicorp/tap/terraform session-manager-plugin`.
4. Check you are in the right account: `aws sts get-caller-identity`.

## Create it

```sh
# Once: the state bucket
cd infra/terraform/bootstrap
terraform init
terraform apply
terraform output -raw backend_config > ../production/backend.hcl

# The stack
cd ../production
cp terraform.tfvars.example terraform.tfvars   # optional: budget email
terraform init -backend-config=backend.hcl
terraform plan -out=tfplan
terraform apply tfplan
```

Keep `bootstrap/terraform.tfstate`; it is ignored by Git. Then:

- **DNS:** in Cloudflare, add an `A` record `marksync` pointing to `terraform output public_ip`, proxy off
  (DNS only).
- **Gemini key (optional):** read it without leaving it in your shell history:

  ```sh
  read -rs GEMINI && aws ssm put-parameter --name /marksync/production/GEMINI_API_KEY \
    --type SecureString --value "$GEMINI" && unset GEMINI
  ```

- **Check the server reached SSM:** `aws ssm start-session --target "$(terraform output -raw instance_id)"`.

## Changing and removing

- Always `plan` and read it before `apply`. A newer Ubuntu image does not replace the server.
- `secrets_version` rotates only the JWT key (everyone is signed out). The database passwords cannot be
  rotated this way, because the databases keep the password they were created with.
- To delete everything: set `protect_instance = false`, apply, then `terraform destroy`. Snapshots taken
  by the backup policy are not deleted with it. The state bucket is protected against `destroy`.

## Checks

CI runs `terraform fmt -check`, `validate` and `terraform test`. The test plans the stack against mocked
AWS providers, so it needs no credentials, and checks the security rules above.
