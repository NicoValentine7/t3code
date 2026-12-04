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
built_app="${apps[0]}"
config="$built_app/Contents/Resources/app-update.yml"
for entry in 'provider: github' 'owner: pingdotgg' 'repo: t3code'; do
  grep -Fxq "$entry" "$config" || { echo "Unexpected update feed in $config" >&2; exit 1; }
done

# Rebrand local personal fork bundle as "T3 Zen" with its custom icon.
# Keep CFBundleName untouched: Electron resolves "<CFBundleName> Helper.app" in
# Contents/Frameworks at startup and aborts with "Unable to find helper app"
# when it does not match the bundled helper names.
plist="$built_app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName T3 Zen" "$plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string T3 Zen" "$plist"
bundle_name=$(/usr/libexec/PlistBuddy -c "Print :CFBundleName" "$plist")
[[ -d "$built_app/Contents/Frameworks/$bundle_name Helper.app" ]] \
  || { echo "Missing helper for CFBundleName '$bundle_name' in $built_app" >&2; exit 1; }
/usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile icon.icns" "$plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string icon.icns" "$plist"
if [[ -f "$PWD/assets/fork/t3-zen.icns" ]]; then
  cp "$PWD/assets/fork/t3-zen.icns" "$built_app/Contents/Resources/icon.icns"
  [[ -f "$built_app/Contents/Resources/electron.icns" ]] && cp "$PWD/assets/fork/t3-zen.icns" "$built_app/Contents/Resources/electron.icns"
  rm -f "$built_app/Contents/Resources/Assets.car"
fi
codesign --force --deep --sign - "$built_app" >/dev/null 2>&1 \
  || { echo "Failed to re-sign $built_app" >&2; exit 1; }
codesign --verify --deep --strict "$built_app" \
  || { echo "Signature check failed for $built_app" >&2; exit 1; }

# Clean up older temporary fork build directories and stale updater cache.
for old in "$PWD"/release/local-fork.*; do
  [[ "$old" == "$output" ]] && continue
  rm -rf "$old"
done
rm -rf "$HOME/Library/Caches/t3code-updater"

install_target="$HOME/Applications/T3 Zen.app"
legacy_fork="$HOME/Applications/T3 Code Fork.app"
legacy_custom="$HOME/Applications/T3 Code Custom.app"
stage_target="$HOME/Applications/T3 Zen (Next).app"
mkdir -p "$HOME/Applications"

is_running=false
if pgrep -f "$install_target/Contents/MacOS/" >/dev/null 2>&1 \
  || pgrep -f "$legacy_fork/Contents/MacOS/" >/dev/null 2>&1 \
  || pgrep -f "$legacy_custom/Contents/MacOS/" >/dev/null 2>&1; then
  is_running=true
fi

if [[ "$is_running" == true ]]; then
  rm -rf "$stage_target"
  ditto "$built_app" "$stage_target"
  if [[ "$auto_restart" == true ]]; then
    swap_plist="/tmp/com.fukuda.swap-t3-zen.plist"
    cat <<EOF > "$swap_plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fukuda.swap-t3-zen</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-c</string>
    <string>sleep 3; osascript -e 'tell application "T3 Zen" to quit' -e 'tell application "T3 Code Fork" to quit' -e 'tell application "T3 Code Custom" to quit' >/dev/null 2>&amp;1 || true; for _ in \$(seq 1 20); do if ! pgrep -f "$install_target/Contents/MacOS/" >/dev/null 2>&amp;1 &amp;&amp; ! pgrep -f "$legacy_fork/Contents/MacOS/" >/dev/null 2>&amp;1 &amp;&amp; ! pgrep -f "$legacy_custom/Contents/MacOS/" >/dev/null 2>&amp;1; then break; fi; sleep 0.5; done; pkill -f "$install_target/Contents/MacOS/" >/dev/null 2>&amp;1 || true; pkill -f "$legacy_fork/Contents/MacOS/" >/dev/null 2>&amp;1 || true; pkill -f "$legacy_custom/Contents/MacOS/" >/dev/null 2>&amp;1 || true; sleep 0.5; rm -rf "$install_target" "$legacy_fork"; mv "$stage_target" "$install_target"; open -a "$install_target"; launchctl bootout gui/\$(id -u)/com.fukuda.swap-t3-zen >/dev/null 2>&amp;1 || true</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
EOF
    launchctl bootout "gui/$(id -u)/com.fukuda.swap-t3-zen" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$swap_plist"
    printf 'Scheduled launchd auto-restart swap for %s (from %s)\n' "$install_target" "$stage_target"
  else
    printf 'Built fork (staged because T3 is running): %s\n' "$stage_target"
  fi
else
  rm -rf "$install_target" "$stage_target" "$legacy_fork"
  ditto "$built_app" "$install_target"
  printf 'Installed fork: %s\n' "$install_target"
  if [[ "$auto_restart" == true ]]; then
    open -a "$install_target" >/dev/null 2>&1 || true
    printf 'Launched fork: %s\n' "$install_target"
  fi
fi
printf 'Built fork: %s\n' "$built_app"
