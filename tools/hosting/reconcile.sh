set -euo pipefail

if [[ $# != 2 || ! -f $1 || ! -s $1 || ! -f $2 || ! -s $2 ]]; then
  echo "Supply a retained machine file and a purge receipt file. Use a JSON array in each." >&2
  exit 1
fi

printf '\\set machines_base64 '
base64 < "$1" | tr -d '\n'
printf '\n\\set purges_base64 '
base64 < "$2" | tr -d '\n'
printf '\n'
cat apps/hub/sql/reconcile.sql
