#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/node_modules/.bin:$PATH"
export T3CODE_DESKTOP_UPDATE_REPOSITORY=pingdotgg/t3code
mkdir -p release
output=$(mktemp -d "$PWD/release/local-fork.XXXXXX")
# electron-builder writes app-update.yml before signing only for zip and dmg targets.
node scripts/build-desktop-artifact.ts --platform mac --target zip --arch arm64 --output-dir "$output"
shopt -s nullglob
archives=("$output"/*.zip)
[[ ${#archives[@]} == 1 ]] || { echo "Expected one desktop archive in $output" >&2; exit 1; }
ditto -x -k "${archives[0]}" "$output"
apps=("$output"/*.app)
[[ ${#apps[@]} == 1 ]] || { echo "Expected one .app in $output" >&2; exit 1; }
config="${apps[0]}/Contents/Resources/app-update.yml"
for entry in 'provider: github' 'owner: pingdotgg' 'repo: t3code'; do
  grep -Fxq "$entry" "$config" || { echo "Unexpected update feed in $config" >&2; exit 1; }
done
printf 'Built fork: %s\n' "${apps[0]}"
