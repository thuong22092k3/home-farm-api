#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
cluster=homefarm
context="kind-$cluster"
namespace=home-farm

if ! kind get clusters | grep -Fxq "$cluster"; then
  kind create cluster --name "$cluster" --wait 180s
fi
k() { kubectl --context "$context" "$@"; }

docker build --target microservices -t home-farm-backend:kind .
kind load docker-image --name "$cluster" home-farm-backend:kind
k create namespace "$namespace" --dry-run=client -o yaml | k apply -f -
k -n "$namespace" create secret generic homefarm-staging \
  --from-literal=PLATFORM_POSTGRES_URL=postgresql://homefarm:homefarm-k8s-local@postgres:5432/homefarm \
  --from-literal=FARMING_MONGO_URL=mongodb://mongo:27017/homefarm_farming \
  --from-literal='RABBITMQ_URL=amqp://homefarm:homefarm-k8s-rabbit@rabbitmq:5672?heartbeat=10' \
  --dry-run=client -o yaml | k apply -f -

k -n "$namespace" create configmap homefarm-migration-001 \
  --from-file=001-platform.sql=database/migrations/001-platform.sql \
  --dry-run=client -o yaml | k apply -f -
# The shared Jobs mount this path. Local PostgreSQL does not use the RDS CA.
k -n "$namespace" create configmap homefarm-rds-ca \
  --from-literal=mode=local --dry-run=client -o yaml | k apply -f -

k -n "$namespace" apply -f deploy/k8s/local/data.yaml
for item in postgres mongo rabbitmq; do
  k -n "$namespace" rollout status "statefulset/$item" --timeout=300s
done
k apply -f deploy/k8s/jobs/migrate.yaml
k -n "$namespace" wait --for=condition=complete job/homefarm-migrate-001 --timeout=180s
sed -e 's|homefarm-backend:staging-placeholder|home-farm-backend:kind|' \
  -e '/image: home-farm-backend:kind/a\
          imagePullPolicy: Never' deploy/k8s/jobs/seed-demo.yaml | k apply -f -
k -n "$namespace" wait --for=condition=complete job/homefarm-seed-demo --timeout=180s
k apply -k deploy/k8s/local
for item in core payment farming logistics notification gateway; do
  k -n "$namespace" rollout restart "deployment/$item"
done
for item in core payment farming logistics notification gateway; do
  k -n "$namespace" rollout status "deployment/$item" --timeout=300s
done
k -n "$namespace" get pods,svc,pvc
