#!/usr/bin/env bash
set -euo pipefail

sources="$(cd "$(dirname "$0")/../native/nagi-gate" && pwd)"
bundle="$HOME/.local/share/nagi-mode/Nagi Mode.app"
launcher="$HOME/.local/bin/nagi-mode"
label=com.fukuda.nagi-mode
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/Contents/MacOS"
install -m 644 "$sources/Info.plist" "$stage/Contents/Info.plist"
swiftc -O "$sources/"*.swift -o "$stage/Contents/MacOS/nagi-mode"
codesign --force --sign - --identifier "$label" "$stage"
codesign --verify --strict "$stage"

mkdir -p "$(dirname "$bundle")" "$(dirname "$launcher")" "$(dirname "$plist")"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
mkdir -p "$bundle/Contents/MacOS"
install -m 644 "$stage/Contents/Info.plist" "$bundle/Contents/Info.plist"
install -m 755 "$stage/Contents/MacOS/nagi-mode" "$bundle/Contents/MacOS/nagi-mode"
codesign --force --sign - --identifier "$label" "$bundle"
codesign --verify --strict "$bundle"
cat > "$stage/launcher" <<'LAUNCHER'
#!/bin/sh
exec "$HOME/.local/share/nagi-mode/Nagi Mode.app/Contents/MacOS/nagi-mode" "$@"
LAUNCHER
install -m 755 "$stage/launcher" "$launcher"
if [[ ! -e "$plist" ]]; then
  "$launcher" active >/dev/null
fi
plutil -create xml1 "$stage/agent.plist"
plutil -insert Label -string "$label" "$stage/agent.plist"
plutil -insert ProgramArguments -array "$stage/agent.plist"
plutil -insert ProgramArguments.0 -string "$bundle/Contents/MacOS/nagi-mode" "$stage/agent.plist"
plutil -insert ProgramArguments.1 -string "--agent" "$stage/agent.plist"
plutil -insert KeepAlive -bool true "$stage/agent.plist"
install -m 644 "$stage/agent.plist" "$plist"
launchctl bootstrap "$domain" "$plist"
