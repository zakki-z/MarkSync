# Server setup and deployment (Ansible)

Runs on the EC2 server that [Terraform](../terraform/README.md) creates. Ansible reaches it through
SSM Session Manager, so the server has no SSH port and there are no SSH keys. It finds the server by its
tags, and works out the registry and the file-transfer bucket from the AWS account id.

| Playbook | What it does | When |
| --- | --- | --- |
| `site.yml` | Package updates, automatic security updates, a 2 GB swap file, the AWS CLI; mounts the data disk at `/srv/data`; installs Docker with its data on that disk, log rotation and ECR sign-in through the server's role | Once on a new server, then after changing these roles |
| `deploy.yml` | Copies the Compose files to `/opt/marksync`, writes `.env` from Parameter Store, pulls one image version, starts the stack, waits until every service is healthy, then checks `https://marksync.quantrest.com/healthz` | Every release |

The secrets are read on the server with its own role and written to `/opt/marksync/.env` (readable by
root only). They never pass through the machine that runs Ansible, and they are hidden from its output.

## Tools

On your machine, in addition to the AWS CLI and your `aws sso login` session from the Terraform setup:

```sh
brew install session-manager-plugin
cd infra/ansible
uv venv --python 3.12 .venv && . .venv/bin/activate   # ansible-core needs Python 3.12+
uv pip install -r requirements.txt
ansible-galaxy collection install -r requirements.yml
ansible-inventory --graph   # should list the server's instance id under @marksync
```

## First deployment

1. Point DNS at the server first: Caddy can only get a certificate once `marksync.quantrest.com` resolves
   to the Terraform `public_ip` output.
2. Prepare the server:

   ```sh
   ansible-playbook site.yml
   ```

3. Build and push the images for the current commit (from the repository root). They are built for
   `linux/amd64`; on an Apple Silicon Mac this runs under emulation and takes a while. After this first
   deployment, the CD workflow does steps 3 and 4 (see [docs/deployment.md](../../docs/deployment.md)).

   ```sh
   scripts/push-images.sh
   ```

4. Deploy that commit:

   ```sh
   ansible-playbook deploy.yml -e image_tag="$(git rev-parse HEAD)"
   ```

## Day to day

- **Roll back:** run the CD workflow by hand with the previous commit's SHA, or run `deploy.yml` with it. Images in ECR are never overwritten, and
  the last 30 are kept.
- **Look at the server:** `aws ssm start-session --target <instance id>`, then
  `sudo docker compose -f /opt/marksync/compose.yaml -f /opt/marksync/compose.prod.yaml ps`, or
  `cd /opt/marksync && sudo docker compose logs -f frontend` (`.env` sets the project and files).
- **Change a secret:** update it in Parameter Store, then deploy again.
- **Backups:** the data disk, which holds the databases, certificates and images, is snapshotted daily by
  AWS (see the Terraform README).

## Checks

CI runs `ansible-lint` with the production profile, a syntax check of both playbooks and ShellCheck on
`scripts/push-images.sh`. None of them need AWS. The playbooks themselves have only been checked this way
and on a local copy of the deploy files; their first real run is against the server.
