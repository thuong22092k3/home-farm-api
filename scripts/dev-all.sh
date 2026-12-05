#!/usr/bin/env bash

set -euo pipefail

api_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
web_dir="$api_dir/../home-farm"
portal_dir="$api_dir/../home-farm-portal"
web_port="${WEB_PORT:-3000}"
portal_port="${PORTAL_PORT:-3001}"
api_port="${API_PORT:-3003}"
api_origin="http://localhost:$api_port"
portal_origin="http://localhost:$portal_port"

for command_name in bun node openssl; do
  if ! command -v "$command_name" >/dev/null; then
    printf 'Cần cài %s để chạy Home Farm.\n' "$command_name" >&2
    exit 1
  fi
done

for project in "$api_dir" "$web_dir" "$portal_dir"; do
  if [ ! -f "$project/package.json" ]; then
    printf 'Không tìm thấy dự án tại %s. Hãy đặt ba repo trong cùng một thư mục.\n' "$project" >&2
    exit 1
  fi
done

if [ "$web_port" = "$portal_port" ] || [ "$web_port" = "$api_port" ] || [ "$portal_port" = "$api_port" ]; then
  printf 'WEB_PORT, PORTAL_PORT và API_PORT cần là ba cổng khác nhau.\n' >&2
  exit 1
fi

if command -v lsof >/dev/null; then
  for port in "$web_port" "$portal_port" "$api_port"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      printf 'Cổng %s đang được sử dụng. Dừng tiến trình cũ hoặc đổi cổng.\n' "$port" >&2
      exit 1
    fi
  done
fi

install_if_needed() {
  if [ ! -x "$1/node_modules/.bin/$2" ]; then
    (cd "$1" && bun install --frozen-lockfile)
  fi
}

install_if_needed "$api_dir" nest
install_if_needed "$web_dir" next
install_if_needed "$portal_dir" next
(cd "$api_dir" && bun --no-env-file run build)

database_mode="${DB:-neon}"
database_url=''
s3_upload=false
if [ "$database_mode" = neon ]; then
  s3_upload=true
  database_url="${PLATFORM_POSTGRES_URL:-}"
  if [ -z "$database_url" ]; then
    pg_config="$HOME/.config/homefarm-neon"
    export PGPASSFILE="${PGPASSFILE:-$pg_config/pgpass}"
    if [ ! -r "$pg_config/pg_service.conf" ] || [ ! -r "$PGPASSFILE" ]; then
      printf 'Cần PLATFORM_POSTGRES_URL hoặc cấu hình homefarm-neon. Dùng make dev DB=memory để chạy demo riêng.\n' >&2
      exit 1
    fi
    database_url="$(node - "$pg_config/pg_service.conf" <<'JS'
const fs = require('node:fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/);
let inProfile = false;
const values = {};
for (const line of lines) {
  if (line.startsWith('[')) inProfile = line.trim() === '[homefarm-neon]';
  else if (inProfile && line.includes('=')) {
    const [name, ...value] = line.split('=');
    values[name.trim()] = value.join('=').trim();
  }
}
if (!values.host || !values.dbname || !values.user) throw Error('Cấu hình homefarm-neon chưa đầy đủ');
const url = new URL('postgresql://localhost');
url.hostname = values.host;
url.port = values.port || '5432';
url.username = values.user;
url.pathname = '/' + encodeURIComponent(values.dbname);
url.searchParams.set('sslmode', 'verify-full');
if (values.channel_binding) url.searchParams.set('channel_binding', values.channel_binding);
console.log(url.href);
JS
)"
  fi
elif [ "$database_mode" != memory ]; then
  printf 'DB chỉ nhận neon hoặc memory.\n' >&2
  exit 1
fi

yolo_python="${FRUIT_COUNT_PYTHON:-$api_dir/.venv-fruit-py313/bin/python}"
yolo_model="${FRUIT_COUNT_MODEL_PATH:-$api_dir/models/best.onnx}"
yolo_worker=false
if [ "$database_mode" = memory ] && [ -x "$yolo_python" ] && [ -r "$yolo_model" ] &&
    "$yolo_python" -c 'import onnxruntime, PIL, numpy' >/dev/null 2>&1; then
  yolo_worker=true
fi

payment_demo=false
if [ "$database_mode" = memory ]; then payment_demo=true; fi

jwt_secret="${AUTH_JWT_SECRET:-$(openssl rand -hex 32)}"
pids=()

cleanup() {
  local pid
  trap - EXIT
  for pid in "${pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

(
  cd "$api_dir"
  if [ "$s3_upload" = true ]; then
    # Load only the local media settings. Keep the demo's other settings isolated.
    media_env_files=()
    for file in .env .env.local .env.s3.local; do
      if [ -f "$file" ]; then media_env_files+=("--env-file=$file"); fi
    done
    while IFS= read -r -d '' setting; do
      export "$setting"
    done < <(bun --no-env-file "${media_env_files[@]}" -e '
      const settings = {
        HOMEFARM_MEDIA_BUCKET: process.env.HOMEFARM_MEDIA_BUCKET || process.env.AWS_S3_BUCKET,
        HOMEFARM_MEDIA_REGION: process.env.HOMEFARM_MEDIA_REGION || process.env.AWS_REGION,
        AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
        AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
        AWS_SESSION_TOKEN: process.env.AWS_SESSION_TOKEN,
      };
      for (const [name, value] of Object.entries(settings)) {
        if (value) process.stdout.write(name + "=" + value + "\0");
      }
    ')
  fi
  exec env PORT="$api_port" PLATFORM_BIND_HOST=127.0.0.1 \
    PLATFORM_POSTGRES_URL="$database_url" HOMEFARM_SPLIT_MODE=false MOMO_SANDBOX_ENABLED=false \
    PAYMENT_SANDBOX_ENABLED="${PAYMENT_SANDBOX_ENABLED:-$payment_demo}" AUTH_JWT_SECRET="$jwt_secret" FRUIT_COUNT_WORKER="$yolo_worker" \
    FRUIT_COUNT_PYTHON="$yolo_python" FRUIT_COUNT_MODEL_PATH="$yolo_model" \
    FRUIT_COUNT_MEDIA_ORIGIN="$portal_origin" \
    bun --no-env-file dist/main.js
) &
pids+=("$!")

(
  cd "$portal_dir"
  exec env HOMEFARM_MEDIA_LOCAL=true HOMEFARM_MEDIA_SHARED_DB="$database_mode" \
    NEXT_PUBLIC_HOMEFARM_S3_UPLOAD="$s3_upload" NEXT_PUBLIC_HOME_FARM_API_URL="$api_origin/api/v1" \
    node "$api_dir/scripts/dev-next.mjs" "$portal_port"
) &
pids+=("$!")

(
  cd "$web_dir"
  exec env NEXT_PUBLIC_API_URL="$api_origin" \
    node "$api_dir/scripts/dev-next.mjs" "$web_port"
) &
pids+=("$!")

printf '\nWeb: http://localhost:%s\nPortal: %s\nAPI: %s/api/v1/health/live\nDB: %s\nYOLO: %s\nCtrl+C để dừng cả ba.\n\n' \
  "$web_port" "$portal_origin" "$api_origin" "$database_mode" "$yolo_worker"

# macOS Bash 3.2 does not provide wait -n.
while :; do
  for index in "${!pids[@]}"; do
    if ! kill -0 "${pids[$index]}" 2>/dev/null; then
      status=0
      wait "${pids[$index]}" || status=$?
      printf 'Tiến trình %s đã dừng (mã %s). Đang dừng các tiến trình còn lại.\n' \
        "$((index + 1))" "$status" >&2
      exit "$((status == 0 ? 1 : status))"
    fi
  done
  sleep 1
done
