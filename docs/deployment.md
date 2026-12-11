# Continuous deployment

`.github/workflows/cd.yml` deploys MarkSync to the AWS server that [Terraform](../infra/terraform/README.md)
creates, using the [Ansible](../infra/ansible/README.md) playbook.

## How a release goes out

1. A pull request is merged into `main`, and CI runs on that commit.
2. When CI passes, the CD workflow starts on the same commit. **Push images** builds the six images for
   `linux/amd64` and pushes them to ECR, tagged with the full commit SHA. It signs in to AWS with the
   push role, which can only push images. Images already pushed for that commit are skipped.
3. **Deploy to production** waits for a reviewer to approve the `production` environment. It then signs
   in with the deploy role, which can reach the server over SSM but cannot push images, and runs
   `ansible-playbook deploy.yml` with that SHA. The playbook pulls the images, waits until every service
   is healthy and checks `https://marksync.quantrest.com/healthz`.

If CI fails, nothing is built or deployed. Only one deployment runs at a time, and a running one is never
cancelled. If several commits are merged while one waits, the newest waiting run replaces the older ones.

**Roll back:** *Actions → CD → Run workflow* with the full SHA of an earlier commit. Its images are still
in ECR (the last 30 are kept), so nothing is built. The job checks out that commit, so its Compose files
and playbook are used too. It still needs approval. Find SHAs with `git log --format='%H %s' main`.

## One-time setup

Do this after the Terraform apply and the first manual deployment
(see the [Ansible README](../infra/ansible/README.md)).

1. **Roles:** pass the Terraform outputs to GitHub as repository variables. They are not secrets.

   ```sh
   cd infra/terraform/production
   gh variable set AWS_PUSH_ROLE_ARN --body "$(terraform output -raw github_push_role_arn)"
   gh variable set AWS_DEPLOY_ROLE_ARN --body "$(terraform output -raw github_deploy_role_arn)"
   ```

2. **Environment:** in *Settings → Environments*, create `production` and set:
   - *Required reviewers*: yourself (and anyone else allowed to release).
   - *Deployment branches and tags*: selected branches, `main` only.

   Required reviewers on a private repository need a paid GitHub plan; on a free plan, make the
   repository public or accept deployments without approval.

3. **Protect `main`:** require pull requests and passing CI before merging. The push role trusts any
   workflow running on `main`, so this is what keeps unreviewed code from building images.

The workflow only runs once `cd.yml` is on `main`: GitHub reads `workflow_run` triggers from the default
branch.
