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

# Clean up older temporary fork build directories and stale updater cache.
for old in "$PWD"/release/local-fork.*; do
  [[ "$old" == "$output" ]] && continue
  rm -rf "$old"
done
rm -rf "$HOME/Library/Caches/t3code-updater"

install_target="$HOME/Applications/T3 Code Fork.app"
stage_target="$HOME/Applications/T3 Code Fork (Next).app"
mkdir -p "$HOME/Applications"
if pgrep -f "$install_target/Contents/MacOS/" >/dev/null 2>&1; then
  rm -rf "$stage_target"
  ditto "${apps[0]}" "$stage_target"
  printf 'Built fork (staged because %s is running): %s\n' "$install_target" "$stage_target"
else
  rm -rf "$install_target" "$stage_target"
  ditto "${apps[0]}" "$install_target"
  printf 'Installed fork: %s\n' "$install_target"
fi
printf 'Built fork: %s\n' "${apps[0]}"
