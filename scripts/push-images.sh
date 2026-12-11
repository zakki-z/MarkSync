#!/usr/bin/env bash
# Builds the six production images for linux/amd64 and pushes them to ECR, tagged with a commit SHA.
#   scripts/push-images.sh [tag]
# tag: defaults to the current commit; the working tree must then be clean so the tag matches the code.
# Uses your AWS credentials to find the registry. Environment:
#   AWS_REGION  defaults to eu-west-2
#   CACHE=gha   reuse build layers between GitHub Actions runs (needs a docker-container builder)
set -euo pipefail

cd "$(dirname "$0")/.."
tag=${1:-$(git rev-parse HEAD)}
region=${AWS_REGION:-eu-west-2}
services=(auth document workspace collaboration frontend nginx)

if [[ -z ${1:-} && -n $(git status --porcelain) ]]; then
  echo "Commit or stash your changes first: the image tag must match the committed code." >&2
  exit 1
fi

account=$(aws sts get-caller-identity --query Account --output text)
registry="$account.dkr.ecr.$region.amazonaws.com"

# Tags are immutable, so a commit that was already pushed (a re-run, or a rollback) is left as it is.
missing=()
for service in "${services[@]}"; do
  if ! aws ecr describe-images --region "$region" --repository-name "marksync-$service" \
    --image-ids "imageTag=$tag" > /dev/null 2>&1; then
    missing+=("$service")
  fi
done
if [[ ${#missing[@]} -eq 0 ]]; then
  echo "All images for $tag are already in $registry."
  exit 0
fi

aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry"

cache=()
if [[ ${CACHE:-} == gha ]]; then
  for service in "${missing[@]}"; do
    cache+=(--set "$service.cache-from=type=gha,scope=$service" \
      --set "$service.cache-to=type=gha,scope=$service,mode=max")
  done
fi

# compose.yaml requires these to be set; building does not use them. Exported values take precedence
# over a local .env, so no real secret reaches the build.
REGISTRY=$registry IMAGE_TAG=$tag DOMAIN=build.invalid \
  JWT_SECRET_KEY=unused POSTGRES_PASSWORD=unused MONGO_PASSWORD=unused \
  docker buildx bake --file compose.yaml --file compose.prod.yaml \
  --set '*.platform=linux/amd64' --push "${cache[@]}" "${missing[@]}"

echo "Pushed ${missing[*]} as $tag to $registry"
