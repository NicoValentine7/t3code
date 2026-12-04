#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/node_modules/.bin:$PATH"
export T3CODE_DESKTOP_UPDATE_REPOSITORY=pingdotgg/t3code

auto_restart=true
for arg in "$@"; do
  case "$arg" in
    --no-restart) auto_restart=false ;;
    --restart) auto_restart=true ;;
  esac
done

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
legacy_target="$HOME/Applications/T3 Code Custom.app"
stage_target="$HOME/Applications/T3 Code Fork (Next).app"
mkdir -p "$HOME/Applications"

is_running=false
if pgrep -f "$install_target/Contents/MacOS/" >/dev/null 2>&1 || pgrep -f "$legacy_target/Contents/MacOS/" >/dev/null 2>&1; then
  is_running=true
fi

if [[ "$is_running" == true ]]; then
  rm -rf "$stage_target"
  ditto "${apps[0]}" "$stage_target"
  if [[ "$auto_restart" == true ]]; then
    nohup bash -c '
      sleep 2
      osascript -e "tell application \"T3 Code Fork\" to quit" >/dev/null 2>&1 || true
      osascript -e "tell application \"T3 Code Custom\" to quit" >/dev/null 2>&1 || true
      for _ in $(seq 1 20); do
        if ! pgrep -f "$1/Contents/MacOS/" >/dev/null 2>&1 && ! pgrep -f "$3/Contents/MacOS/" >/dev/null 2>&1; then
          break
        fi
        sleep 0.5
      done
      pkill -f "$1/Contents/MacOS/" >/dev/null 2>&1 || true
      pkill -f "$3/Contents/MacOS/" >/dev/null 2>&1 || true
      sleep 0.5
      rm -rf "$1"
      mv "$2" "$1"
      open "$1"
    ' _ "$install_target" "$stage_target" "$legacy_target" >/dev/null 2>&1 &
    printf 'Scheduled auto-restart swap for %s (from %s)\n' "$install_target" "$stage_target"
  else
    printf 'Built fork (staged because T3 Code is running): %s\n' "$stage_target"
  fi
else
  rm -rf "$install_target" "$stage_target"
  ditto "${apps[0]}" "$install_target"
  printf 'Installed fork: %s\n' "$install_target"
  if [[ "$auto_restart" == true ]]; then
    open "$install_target" >/dev/null 2>&1 || true
    printf 'Launched fork: %s\n' "$install_target"
  fi
fi
printf 'Built fork: %s\n' "${apps[0]}"
