# Deployment

MarkSync runs at https://marksync.quantrest.com on one EC2 server in `eu-west-2`, using `compose.yaml`
with `compose.prod.yaml`. Expect roughly USD 40–45 a month, mostly the instance.

| Tool | Folder | What it does |
| --- | --- | --- |
| Terraform | `infra/terraform` | Creates the AWS resources (below). `bootstrap/` makes the S3 bucket that holds the state of `production/`. |
| Ansible | `infra/ansible` | `site.yml` prepares the server once; `deploy.yml` deploys one image version. It connects through SSM, so the server has no SSH port or keys. |
| GitHub Actions | `.github/workflows/cd.yml` | Builds, pushes and deploys every commit on `main` after CI passes and you approve it. |

Terraform creates:

- **Network:** a VPC with one public subnet; the firewall allows only ports 80 and 443.
- **Server:** Ubuntu 24.04 on `t3.medium` with a fixed IP, IMDSv2 only, and encrypted disks. A separate data
  disk holds everything Docker stores (databases, certificates, images) and is snapshotted daily, with 7
  days kept.
- **Images:** six private ECR repositories with immutable tags and scanning on push; the last 30 images are
  kept.
- **Secrets:** `JWT_SECRET_KEY`, `POSTGRES_PASSWORD` and `MONGO_PASSWORD`, generated as SecureStrings
  under `/marksync/production/`. Their values never appear in the plan or the state. The server reads them
  with its own role and writes `/opt/marksync/.env`, readable by root only.
- **Access:** a server role; a GitHub push role that `main` can use to push images only; a GitHub deploy
  role that only the `production` environment can use to reach the server; and an S3 bucket Ansible uses
  to copy files over SSM.
- **Optional:** a monthly budget with email alerts.

In production, Caddy listens on ports 80 and 443, gets the certificate for `DOMAIN` and redirects HTTP to
HTTPS. Cookies are `Secure` and only `https://DOMAIN` is an allowed origin.

## Going live (once)

**1. AWS account.** Turn on MFA for the root user and create no root access keys. In **IAM Identity
Center**, create your own user with the **AdministratorAccess** permission set, assign it to the account,
then sign in on your Mac:

```sh
brew install awscli hashicorp/tap/terraform gh
brew install --cask session-manager-plugin
aws configure sso                  # profile name: marksync, region: eu-west-2
export AWS_PROFILE=marksync        # add to ~/.zprofile
aws sso login
aws sts get-caller-identity        # must show your user, not root
```

If your profile uses `aws login` instead, also run
`eval "$(aws configure export-credentials --format env)"` so Terraform gets the credentials.

**2. State bucket:**

```sh
cd infra/terraform/bootstrap
terraform init && terraform apply
terraform output -raw backend_config > ../production/backend.hcl
```

Keep `bootstrap/terraform.tfstate` (Git ignores it) and back it up.

**3. The stack:**

```sh
cd ../production
cp terraform.tfvars.example terraform.tfvars   # optional: budget email
terraform init -backend-config=backend.hcl
terraform plan -out=tfplan                      # read it
terraform apply tfplan
```

Wait a few minutes, then check the server reached SSM:
`aws ssm start-session --target "$(terraform output -raw instance_id)"`.

**4. DNS.** `quantrest.com` is registered at GoDaddy, but its DNS is hosted at Cloudflare, so add the
record in **Cloudflare → DNS → Records**: type `A`, name `marksync`, the `public_ip` output, **DNS only
(grey cloud)**. Caddy needs it to resolve before it can get a certificate:
`dig +short marksync.quantrest.com` must print the IP.

**5. Gemini key (optional).** Store it without leaving it in your shell history:

```sh
read -rs GEMINI && aws ssm put-parameter --name /marksync/production/GEMINI_API_KEY \
  --type SecureString --value "$GEMINI" && unset GEMINI
```

**6. First deployment** (the image tag is the commit, so the working tree must be clean):

```sh
cd infra/ansible
uv venv --python 3.12 .venv && . .venv/bin/activate
uv pip install -r requirements.txt
ansible-galaxy collection install -r requirements.yml
ansible-inventory --graph              # lists the server
ansible-playbook site.yml              # Docker, data disk, updates
(cd ../.. && scripts/push-images.sh)   # slow on Apple Silicon: emulated amd64 build
ansible-playbook deploy.yml -e image_tag="$(git rev-parse HEAD)"
```

The deploy waits until every service is healthy and checks `https://marksync.quantrest.com/healthz`.

**7. Automatic deployments.** Give GitHub the two role ARNs (they are not secrets):

```sh
gh auth login
cd infra/terraform/production
gh variable set AWS_PUSH_ROLE_ARN --body "$(terraform output -raw github_push_role_arn)"
gh variable set AWS_DEPLOY_ROLE_ARN --body "$(terraform output -raw github_deploy_role_arn)"
```

Then, in the repository's **Settings**:

- **Environments:** create `production`, add yourself as **Required reviewer**, and allow the `main`
  branch only. (Required reviewers on a private repository need a paid plan.)
- **Branches:** protect `main` with required pull requests and passing checks. The push role trusts any
  workflow on `main`, so this keeps unreviewed code from building images.

## Releasing

1. Merge a pull request into `main`; CI runs on the merge commit.
2. If CI passes, **Push images** builds the six images for that commit and pushes them to ECR, tagged
   with its SHA. Images already pushed are skipped.
3. **Deploy to production** waits under **Actions → CD** until you click **Review deployments → Approve
   and deploy**, then runs `deploy.yml` with that SHA.

Only one deployment runs at a time and none is cancelled halfway. If CI fails, nothing is deployed.

**Roll back:** **Actions → CD → Run workflow** with the full SHA of an earlier commit
(`git log --format='%H %s' main`). Its images are reused, and that commit's Compose files and playbook are
used too. It still needs approval.

**Infrastructure changes** are not deployed by CD: run `terraform plan` and `terraform apply` yourself.

## Day to day

- **Look at the server:** `aws ssm start-session --target <instance id>`, then
  `cd /opt/marksync && sudo docker compose ps` or `sudo docker compose logs -f frontend`.
- **Change a secret:** update it in Parameter Store (`--overwrite`), then deploy again.
  `secrets_version` in Terraform rotates the JWT key (everyone is signed out); database passwords cannot
  be rotated this way.
- **Re-run server setup** (`site.yml`) after changing the `base`, `data_disk` or `docker` roles.
- **Try the production setup locally:** set `DOMAIN=localhost`, `REGISTRY` and `IMAGE_TAG` in `.env`,
  then `docker compose -f compose.yaml -f compose.prod.yaml up --build -d --wait`. Caddy uses an untrusted
  local certificate.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `No valid credential sources found` | `export AWS_PROFILE=marksync`, sign in again, and with `aws login` run the `export-credentials` line from step 1. |
| `errored.tfstate` appears | An apply could not save its state, often because credentials expired. Run `terraform state push errored.tfstate` before anything else, then `plan`. |
| Browser certificate warning | The DNS record is missing, still propagating or proxied (orange cloud). Fix it, then run `deploy.yml` again. |
| `ansible-inventory` lists nothing | Credentials are missing or expired, or the server is still starting. |
| CD never starts | CI must have passed on a push to `main`. |
| `AccessDenied` in Actions | Check the two variables and that the environment is named exactly `production`. |

## Removing it

Set `protect_instance = false` in `terraform.tfvars`, `apply`, then `terraform destroy`. This deletes the
databases. Snapshots are not deleted with it (remove them under **EC2 → Snapshots**), and the state bucket
is protected against `destroy`.

## Checks

CI runs `terraform fmt`, `validate` and `terraform test` (against mocked AWS, no credentials needed),
`ansible-lint` with the production profile, a syntax check of both playbooks, ShellCheck on
`scripts/push-images.sh`, and `actionlint` on the workflows.
