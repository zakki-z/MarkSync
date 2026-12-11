#!/usr/bin/env bash
# Builds the six production images for linux/amd64 and pushes them to ECR, tagged with a commit SHA.
#   scripts/push-images.sh <registry> [tag]
# registry: `terraform -chdir=infra/terraform/production output -raw ecr_registry`
# tag: defaults to the current commit; the working tree must be clean so the tag matches the code.
set -euo pipefail

cd "$(dirname "$0")/.."
registry=${1:?usage: scripts/push-images.sh <registry> [tag]}
tag=${2:-$(git rev-parse HEAD)}
services=(auth document workspace collaboration frontend nginx)

if [[ -z ${2:-} && -n $(git status --porcelain) ]]; then
  echo "Commit or stash your changes first: the image tag must match the committed code." >&2
  exit 1
fi

region=$(cut -d. -f4 <<<"$registry")
aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry"

# compose.yaml requires these to be set; building does not use them. --env-file /dev/null keeps a
# local .env with real secrets out of the build.
compose() {
  REGISTRY=$registry IMAGE_TAG=$tag DOMAIN=build.invalid \
    JWT_SECRET_KEY=unused POSTGRES_PASSWORD=unused MONGO_PASSWORD=unused \
    DOCKER_DEFAULT_PLATFORM=linux/amd64 \
    docker compose --env-file /dev/null -f compose.yaml -f compose.prod.yaml "$@"
}

compose build "${services[@]}"
compose push "${services[@]}"
echo "Pushed ${services[*]} as $tag to $registry"
