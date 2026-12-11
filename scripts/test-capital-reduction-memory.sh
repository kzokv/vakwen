#!/usr/bin/env bash
set -euo pipefail

# An input image lets the same current harness test an unmodified baseline image.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
project="vakwen-capital-memory-$$"
image="${1:-$project:api}"
api="$project-api"
postgres="$project-postgres"
redis="$project-redis"

cleanup() {
  docker rm -f -v "$api" "$postgres" "$redis" >/dev/null 2>&1 || true
  docker network rm "$project" >/dev/null 2>&1 || true
  if [[ "$image" == "$project:api" ]]; then
    docker image rm "$image" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ $# -eq 0 ]]; then
  docker build -t "$image" -f "$root/apps/api/Dockerfile" "$root"
fi

docker network create --internal "$project" >/dev/null
docker run --detach --name "$postgres" --network "$project" --network-alias postgres \
  -e POSTGRES_USER=app -e POSTGRES_PASSWORD=app -e POSTGRES_DB=capital_reduction_memory postgres:16 >/dev/null
docker run --detach --name "$redis" --network "$project" --network-alias redis redis:7 >/dev/null
for _ in {1..60}; do
  if docker exec "$postgres" pg_isready -h 127.0.0.1 -U app -d capital_reduction_memory >/dev/null 2>&1 \
    && docker exec "$redis" redis-cli ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$postgres" pg_isready -h 127.0.0.1 -U app -d capital_reduction_memory >/dev/null
docker exec "$redis" redis-cli ping >/dev/null

docker create --name "$api" --network "$project" --memory 512m --memory-swap 512m --ulimit core=0 \
  --entrypoint node \
  -e NODE_ENV=test -e AUTH_MODE=dev_bypass -e PERSISTENCE_BACKEND=postgres \
  -e DB_URL=postgres://app:app@postgres:5432/capital_reduction_memory -e REDIS_URL=redis://redis:6379 \
  -e APP_CONFIG_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  -e FX_PROVIDER_MOCK=true -e AU_PROVIDER_MOCK=true -e KR_PROVIDER_MOCK=true \
  "$image" /app/capitalReductionMemory.mjs >/dev/null
docker cp "$root/apps/api/test/acceptance/capitalReductionMemory.mjs" "$api:/app/capitalReductionMemory.mjs"

docker start "$api" >/dev/null
status="$(docker wait "$api")"
docker logs "$api"
docker inspect --format 'API container: exit={{.State.ExitCode}} oomKilled={{.State.OOMKilled}}' "$api"
exit "$status"
