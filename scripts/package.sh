#!/usr/bin/env bash
set -euo pipefail
project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
output_dir="$(cd "$project_dir/.." && pwd)"
version="$(node -p "require('$project_dir/package.json').version")"
archive="$output_dir/Deal-Breaker-$version.zip"
cd "$project_dir"
zip -qr "$archive" manifest.json sidepanel.html src styles icons README.md PRIVACY.md PREMIUM_PLAN.md package.json tests scripts
echo "$archive"
