#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
target="$root/data/public/izs"
repository=https://github.com/genpat-it/cohesive-ngsmanager.git
revision=5c2d0192e116f50d7905f289b81d61fd9d61d2cf

if [[ -f "$target/.source-revision" && "$(cat "$target/.source-revision")" == "$revision" ]]; then
    printf 'IZS source is ready at %s\n' "$target"
    exit 0
fi
if [[ -e "$target" || -L "$target" ]]; then
    printf 'IZS source already exists at %s\n' "$target" >&2
    exit 1
fi

mkdir -p "$(dirname -- "$target")"
scratch="$(mktemp -d "$root/data/public/.izs-install.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
git init -q "$scratch/repo"
git -C "$scratch/repo" fetch -q --depth=1 "$repository" "$revision"
test "$(git -C "$scratch/repo" rev-parse FETCH_HEAD)" = "$revision"
mkdir "$scratch/source"
git -C "$scratch/repo" archive FETCH_HEAD | tar -xf - -C "$scratch/source"
printf '%s\n' "$revision" > "$scratch/source/.source-revision"
python3 - "$scratch/source" "$target" "$revision" <<'PYTHON'
import errno
import os
import pathlib
import sys

source, target, revision = sys.argv[1:]
try:
    os.rename(source, target)
except OSError as error:
    marker = pathlib.Path(target) / '.source-revision'
    if error.errno not in (errno.EEXIST, errno.ENOTEMPTY) or not marker.is_file() or marker.read_text().strip() != revision:
        raise
PYTHON
printf 'IZS source is ready at %s (%s)\n' "$target" "$revision"
