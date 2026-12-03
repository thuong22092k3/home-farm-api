#!/bin/sh
set -eu
umask 077
export PGCONNECT_TIMEOUT=15
export PGSERVICEFILE="${PGSERVICEFILE:-$HOME/.pg_service.conf}"

pg_bin="${PG_BIN:-/opt/homebrew/opt/libpq/bin}"
backup_dir="${BACKUP_DIR:-$HOME/Documents/homefarm-backups}"
mkdir -p "$backup_dir"

scratch=$(mktemp -d "$backup_dir/.neon.XXXXXXXX")
trap 'rm -f "$scratch/backup.dump"; rmdir "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

archive="$scratch/backup.dump"
suffix=${scratch##*.}
destination="$backup_dir/homefarm-$(date -u +%Y%m%dT%H%M%SZ)-$suffix.dump"

"$pg_bin/pg_dump" --dbname='service=homefarm-neon' --no-password --format=custom --file="$archive"
"$pg_bin/pg_restore" --list "$archive" >/dev/null
ln "$archive" "$destination"
printf '%s\n' "$destination"
