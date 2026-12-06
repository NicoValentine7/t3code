#!/usr/bin/env bash
set -euo pipefail

t3code_home=${T3CODE_HOME:-"$HOME/.t3"}
settings_path="$t3code_home/userdata/settings.json"
voicebar_state="$HOME/.local/state/voicebar/state.json"
swap_policy=${T3_ZEN_SWAP_POLICY:-continue}
user_idle_min_sec=${T3_ZEN_USER_IDLE_MIN_SEC:-20}
state_db=${T3_ZEN_STATE_DB:-"$t3code_home/userdata/statev2.sqlite"}
applications_dir=${T3_ZEN_APPLICATIONS_DIR:-"$HOME/Applications"}
stage_dir=${T3_ZEN_STAGE_DIR:-"$HOME/.local/state/mac-app-updates/stage.noindex"}
updater_cache_dir=${T3_ZEN_UPDATER_CACHE_DIR:-"$HOME/Library/Caches/nagi-t3-updater"}
lock_root=${T3_ZEN_LOCK_DIR:-/tmp/com.fukuda.t3-zen-locks}
swap_label=${T3_ZEN_SWAP_LABEL:-com.fukuda.swap-t3-zen}
swap_runtime_dir=${T3_ZEN_SWAP_RUNTIME_DIR:-/tmp}
swap_poll_sec=${T3_ZEN_SWAP_POLL_SEC:-2}
swap_quiet_checks=${T3_ZEN_SWAP_QUIET_CHECKS:-4}
quit_timeout_sec=${T3_ZEN_QUIT_TIMEOUT_SEC:-60}
build_lock_timeout_sec=${T3_ZEN_BUILD_LOCK_TIMEOUT_SEC:-1800}
lsregister_bin=${T3_ZEN_LSREGISTER:-/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister}

install_target="$applications_dir/Nagi T3.app"
legacy_zen="$applications_dir/T3 Zen.app"
stage_target="$stage_dir/Nagi T3 (Next).app"
manual_stage="$stage_dir/.Nagi T3 (Next).no-restart"
stage_temp="$stage_dir/.Nagi T3 (Staging.$$).app"
target_bundles=(
  "$install_target" "$legacy_zen"
)
if [[ "$applications_dir" != /Applications ]]; then
  target_bundles+=("/Applications/Nagi T3.app")
fi

held_build=false
held_stage=false
held_swap=false
cleanup_stage_temp=false

is_lock_held() {
  local path="$lock_root/$1.lock" pid
  [[ -d "$path" ]] || return 1
  # A creator can have made the directory but not published the PID yet.
  [[ -f "$path/pid" ]] || sleep 0.1
  IFS= read -r pid 2>/dev/null < "$path/pid" && [[ "$pid" =~ ^[1-9][0-9]{0,9}$ ]] &&
    kill -0 "$pid" 2>/dev/null
}

lock_directory() (
  local name=$1 action=$2 path="$lock_root/$1.lock" pid result
  # Serialize PID publication and stale recovery on a stable inode. Two
  # reclaimers must never remove the winner's newly created directory.
  umask 077
  exec 9>>"$lock_root/.$name.guard" || return 2
  result=0
  if [[ -x /usr/bin/lockf ]]; then
    /usr/bin/lockf -s -t 0 9 || result=$?
  else
    flock -x -n -E 75 9 || result=$?
  fi
  if (( result == 75 )); then return 1; fi
  if (( result != 0 )); then return 2; fi

  if [[ "$action" == release ]]; then
    if IFS= read -r pid 2>/dev/null < "$path/pid" && [[ "$pid" == "$$" ]]; then
      rm -rf -- "$path" || return 2
    fi
    return 0
  fi

  if ! mkdir "$path" 2>/dev/null; then
    [[ -d "$path" ]] || return 2
    if is_lock_held "$name"; then return 1; fi
    rm -rf -- "$path" && mkdir "$path" || return 2
  fi
  printf '%s\n' "$$" > "$path/pid.tmp" && mv -f -- "$path/pid.tmp" "$path/pid" || return 2
)

acquire_lock() {
  local name=$1 deadline=$((SECONDS + $2)) result
  while true; do
    if lock_directory "$name" acquire; then
      printf -v "held_$name" '%s' true
      return 0
    else
      result=$?
    fi
    if (( result != 1 || SECONDS >= deadline )); then return "$result"; fi
    sleep 0.1
  done
}

release_lock() {
  local name=$1 owned="held_$1" result
  [[ "${!owned}" == true ]] || return 0
  while true; do
    if lock_directory "$name" release; then
      printf -v "$owned" '%s' false
      return 0
    else
      result=$?
    fi
    if (( result != 1 )); then
      printf 'Could not release %s lock\n' "$name" >&2
      return "$result"
    fi
    sleep 0.1
  done
}

cleanup() {
  if [[ "$cleanup_stage_temp" == true ]]; then rm -rf -- "$stage_temp" || true; fi
  release_lock stage || true
  if [[ "$held_swap" == true ]]; then release_lock swap || true; fi
  release_lock build || true
}

continuable_run_predicate() {
  cat <<'SQL'
status = 'running' AND run_id IN (
  SELECT r.run_id
  FROM orchestration_v2_projection_runs r
  JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
  JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = r.provider_thread_id
  JOIN orchestration_v2_projection_provider_sessions s ON s.provider_session_id = p.provider_session_id
  WHERE r.status = 'running'
    AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled'
    AND (json_extract(t.payload_json,'$.snoozedUntil') IS NULL
      OR julianday(json_extract(t.payload_json,'$.snoozedUntil')) <= julianday('now'))
    AND p.thread_id = r.thread_id AND p.owner_node_id IS NULL AND p.status = 'active'
    AND s.status NOT IN ('stopped','error')
    AND json_extract(r.payload_json,'$.providerInstanceId') = json_extract(t.payload_json,'$.providerInstanceId')
    AND json_extract(r.payload_json,'$.providerInstanceId') = json_extract(p.payload_json,'$.providerInstanceId')
    AND json_extract(r.payload_json,'$.providerInstanceId') = json_extract(s.payload_json,'$.providerInstanceId')
    AND json_extract(p.payload_json,'$.nativeThreadRef.nativeId') IS NOT NULL
    AND json_extract(p.payload_json,'$.nativeThreadRef.strength') = 'strong'
    AND json_extract(p.payload_json,'$.nativeThreadRef.driver') = json_extract(p.payload_json,'$.driver')
    AND json_extract(p.payload_json,'$.driver') = json_extract(s.payload_json,'$.driver')
    AND 'running' = (
      SELECT v.status FROM orchestration_v2_projection_provider_turns v
      WHERE v.provider_thread_id = p.provider_thread_id
        AND v.run_attempt_id = json_extract(r.payload_json,'$.activeAttemptId')
      ORDER BY v.ordinal DESC LIMIT 1
    )
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items i WHERE i.run_id = r.run_id
        AND i.type = 'run_interrupt_request' AND i.status = 'completed'
    )
)
SQL
}

sqlite_activity() {
  local policy=$1 sqlite rule reason table predicate schema_query schema counts sql line index=0
  local active_run="status IN ('queued','preparing','starting','running','waiting')"
  local pending_item="status IN ('pending','running','waiting')"
  local native_thread="EXISTS (
    SELECT 1 FROM orchestration_v2_projection_provider_threads p
    WHERE p.provider_thread_id = orchestration_v2_projection_runs.provider_thread_id
      AND json_extract(p.payload_json,'$.nativeThreadRef.nativeId') IS NOT NULL
  )"
  local rules=(
    "runs|orchestration_v2_projection_runs|$active_run"
    "provider_turns|orchestration_v2_projection_provider_turns|status IN ('queued','pending','starting','running','waiting')"
    "turn_items|orchestration_v2_projection_turn_items|type IN ('command_execution','dynamic_tool','subagent') AND status IN ('pending','running','waiting')"
    "subagents|orchestration_v2_projection_subagents|status IN ('queued','pending','starting','running','waiting')"
    "runtime_requests|orchestration_v2_projection_runtime_requests|status = 'pending'"
    "outbox|orchestration_v2_effect_outbox|status = 'running' OR (status = 'pending' AND (attempt_count = 0 OR available_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 seconds')))"
    "workflow_runs|workflow_runs|ended_at IS NULL AND status IN ('queued','pending','starting','running')"
    "workflow_steps|workflow_steps|ended_at IS NULL AND status = 'running' AND kind NOT IN ('wait','sleep','queue')"
    "secret_requests|orchestration_v2_projection_turn_items|type = 'secret_request' AND (json_extract(payload_json,'$.secretStatus') = 'pending' OR (json_extract(payload_json,'$.secretStatus') IS NULL AND status = 'pending'))"
  )
  if [[ "$policy" == continue ]]; then
    rules+=(
      "in_flight_tools|orchestration_v2_projection_turn_items|type IN ('command_execution','dynamic_tool') AND $pending_item"
      "restart_continuations|orchestration_v2_projection_runs|$active_run AND json_extract(payload_json,'$.restartContinuationOfRunId') IS NOT NULL"
      "no_native_thread|orchestration_v2_projection_runs|$active_run"
      "noncontinuable_runs|orchestration_v2_projection_runs|$active_run"
    )
  fi
  local rule_count=${#rules[@]}
  if [[ ! -e "$state_db" && ! -L "$state_db" ]]; then
    local directory
    directory=$(dirname -- "$state_db")
    while [[ ! -d "$directory" && "$directory" != "." && "$directory" != "/" ]]; do
      directory=$(dirname -- "$directory")
    done
    [[ -x "$directory" ]]
    return
  fi
  [[ -f "$state_db" && -r "$state_db" ]] || return 1
  sqlite=$(command -v sqlite3 || printf '%s\n' /usr/bin/sqlite3)
  local sqlite_args=(-readonly -cmd ".timeout 2000" -init /dev/null -batch -bail -noheader "$state_db")
  schema_query="SELECT ''"
  for rule in "${rules[@]}"; do
    IFS='|' read -r reason table predicate <<< "$rule"
    schema_query+=" || EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='$table')"
  done
  schema_query+=" || (SELECT count(*) = 2 FROM sqlite_master WHERE type='table' AND name IN ('orchestration_v2_projection_threads','orchestration_v2_projection_run_attempts'))"
  schema_query+=" || (SELECT count(*) = 5 FROM sqlite_master WHERE type='table' AND name IN (
    'orchestration_v2_projection_threads','orchestration_v2_projection_provider_threads',
    'orchestration_v2_projection_provider_sessions','orchestration_v2_projection_provider_turns',
    'orchestration_v2_projection_turn_items'))"
  schema_query+=" || EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='orchestration_v2_projection_provider_threads');"
  schema=$("$sqlite" "${sqlite_args[@]}" "PRAGMA query_only = ON; $schema_query" && printf .) || return 1
  [[ "$schema" == *$'\n.' ]] || return 1
  schema=${schema%$'\n.'}
  [[ "$schema" =~ ^[01]+$ && ${#schema} -eq $((rule_count + 3)) ]] || return 1

  # Use one read transaction for every count, and verify the table list in
  # that same snapshot in case a migration ran after the first query.
  sql="PRAGMA query_only = ON; BEGIN; $schema_query"
  for rule in "${rules[@]}"; do
    IFS='|' read -r reason table predicate <<< "$rule"
    if [[ "${schema:index:1}" == 1 ]]; then
      if [[ "$reason" == provider_turns && "${schema:rule_count:1}" == 1 ]]; then
        # Deleting a thread can leave a running turn label on a cancelled attempt.
        predicate+=" AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
          JOIN orchestration_v2_projection_run_attempts a ON a.thread_id=t.thread_id
          WHERE t.thread_id=$table.thread_id AND a.attempt_id=$table.run_attempt_id
          AND t.deleted_at IS NOT NULL AND a.status='cancelled')"
      fi
      case "$reason" in
        in_flight_tools)
          if [[ "${schema:0:1}" == 1 ]]; then
            predicate+=" AND run_id IN (SELECT run_id FROM orchestration_v2_projection_runs WHERE $active_run)"
          else
            predicate+=" AND 0"
          fi ;;
        no_native_thread)
          if [[ "${schema:rule_count+2:1}" == 1 ]]; then predicate+=" AND NOT ($native_thread)"; fi ;;
        noncontinuable_runs)
          if [[ "${schema:rule_count+2:1}" == 1 ]]; then
            predicate+=" AND $native_thread"
            # Require the live provider state used by RestartContinuation.ts.
            if [[ "${schema:rule_count+1:1}" == 1 ]]; then
              predicate+=" AND NOT ($(continuable_run_predicate))"
            fi
          else
            predicate+=" AND 0"
          fi ;;
      esac
      sql+=" SELECT '$reason=' || count(*) FROM $table WHERE $predicate;"
    fi
    index=$((index + 1))
  done
  counts=$("$sqlite" "${sqlite_args[@]}" "$sql COMMIT;" && printf .) || return 1
  [[ "$counts" == *$'\n.' ]] || return 1
  counts=${counts%$'\n.'}
  index=0
  {
    IFS= read -r line && [[ "$line" == "$schema" ]] || return 1
    for rule in "${rules[@]}"; do
      IFS='|' read -r reason table predicate <<< "$rule"
      if [[ "${schema:index:1}" == 1 ]]; then
        IFS= read -r line && [[ "$line" =~ ^${reason}=(0|[1-9][0-9]*)$ ]] || return 1
        if [[ "$line" != "$reason=0" ]]; then printf '%s\n' "$line"; fi
      fi
      index=$((index + 1))
    done
    if IFS= read -r line; then return 1; fi
  } <<< "$counts"
}

effective_swap_policy() {
  if [[ "$swap_policy" == idle || ( ! -e "$settings_path" && ! -L "$settings_path" ) ]]; then
    printf '%s\n' "$swap_policy"
    return
  fi
  local decision
  decision=$(jq -sr '
    if length != 1 or (.[0] | type != "object") then error("invalid settings") else
      .[0] | if .continueThreadsAfterServerUpdate == false or
        any((.projectSettingsOverrides // {})[]; .continueThreadsAfterServerUpdate == false)
      then "idle" else "continue" end
    end
  ' "$settings_path" 2>/dev/null) || {
    printf 'idle\n'
    printf 'Using idle policy because continuation settings could not be read\n' >&2
    return
  }
  printf '%s\n' "$decision"
}

voicebar_is_idle() {
  [[ -e "$voicebar_state" || -L "$voicebar_state" ]] || return 0
  jq -se 'length == 1 and (.[0] | type == "object" and .active == false and .phase == "idle")' \
    "$voicebar_state" >/dev/null 2>&1
}

input_is_idle() {
  local processes hid front_status=0
  processes=$(ps -axo pid=,comm=) || return 1
  any_target_running || return 0
  hid=$(ioreg -c IOHIDSystem) || return 1
  local hid_pattern='"HIDIdleTime"[[:blank:]]*=[[:blank:]]*(0|[1-9][0-9]{0,17})[[:space:]]'
  [[ "$hid"$'\n' =~ $hid_pattern ]] || return 1
  (( BASH_REMATCH[1] >= user_idle_min_sec * 1000000000 )) && return 0
  is_target_frontmost || front_status=$?
  [[ "$front_status" == 1 ]]
}

check_idle() {
  local busy="" activity reason policy
  if [[ "$swap_policy" != continue && "$swap_policy" != idle ]]; then
    printf 'busy:swap_policy\n'
    return 1
  fi
  if [[ "$swap_policy" == continue && ! "$user_idle_min_sec" =~ ^(0|[1-9][0-9]{0,8})$ ]]; then
    printf 'busy:user_idle_setting\n'
    return 1
  fi
  policy=$(effective_swap_policy)
  if [[ "$held_build" == false ]] && is_lock_held build; then busy+="build_lock,"; fi
  if [[ "$held_stage" == false ]] && is_lock_held stage; then busy+="stage_lock,"; fi
  if activity=$(sqlite_activity "$policy"); then
    while IFS= read -r reason; do
      case "$policy:$reason" in
        continue:runs=*|continue:provider_turns=*|continue:turn_items=*|continue:subagents=*)
          printf 'continuable:%s\n' "$reason" >&2 ;;
        *) if [[ -n "$reason" ]]; then busy+="$reason,"; fi ;;
      esac
    done <<< "$activity"
  else
    busy+="sqlite_error,"
  fi
  if ! voicebar_is_idle; then busy+="voicebar,"; fi
  if [[ "$policy" == continue ]] && ! input_is_idle; then busy+="user_active,"; fi
  if [[ -n "$busy" ]]; then
    printf 'busy:%s\n' "${busy%,}"
    return 1
  fi
  printf 'idle\n'
}

is_app_bundle_running() {
  local bundle=$1 match_pid=${2:-} pid executable
  while read -r pid executable; do
    if [[ "$executable" == "$bundle/Contents/"* && ( -z "$match_pid" || "$pid" == "$match_pid" ) ]]; then
      return 0
    fi
  done <<< "$processes"
  return 1
}

fallback_running() {
  local pid executable
  while read -r pid executable; do
    case "$executable" in
      */"T3 Code (Beta).app/Contents/"*|*/"T3 Code.app/Contents/"*) return 0 ;;
    esac
  done <<< "$processes"
  return 1
}

launch_installed() {
  processes=$(ps -axo pid=,comm=) || return 1
  if fallback_running; then
    printf 'Installed fork without launching while T3 Code is running: %s\n' "$install_target"
    return 0
  fi
  open "$@" -a "$install_target"
}

any_target_running() {
  local bundle
  for bundle in "${target_bundles[@]}"; do
    if is_app_bundle_running "$bundle"; then return 0; fi
  done
  return 1
}

is_target_frontmost() {
  local front info bundle pid_pattern='(^|[[:space:]])"?pid"?[[:space:]]*=[[:space:]]*([0-9]+)'
  front=$(lsappinfo front 2>/dev/null) && [[ -n "$front" ]] || return 2
  info=$(lsappinfo info -only pid -only name "$front" 2>/dev/null) || return 2
  [[ "$info" =~ $pid_pattern ]] || return 2
  local pid="${BASH_REMATCH[2]}"
  for bundle in "${target_bundles[@]}"; do
    if is_app_bundle_running "$bundle" "$pid"; then return 0; fi
  done
  return 1
}

replace_bundle() (
  trap '' TERM INT HUP
  local source=$1 target=$2 backup=""
  mkdir -p -- "${target%/*}" "$stage_dir" || return 1
  if [[ -e "$target" || -L "$target" ]]; then
    backup=$(mktemp -d "$stage_dir/previous.XXXXXX") || return 1
    if ! mv -- "$target" "$backup/"; then
      rmdir -- "$backup"
      return 1
    fi
  fi
  if ! mv -- "$source" "$target"; then
    if [[ -n "$backup" ]]; then
      if mv -- "$backup/${target##*/}" "$target"; then rmdir -- "$backup"
      else printf 'Could not restore previous bundle from %s\n' "$backup" >&2
      fi
    fi
    return 1
  fi
  if [[ -n "$backup" ]]; then rm -rf -- "$backup"; fi
)

remove_legacy_bundles() {
  local bundle
  for bundle in "$legacy_zen"; do
    if [[ -e "$bundle" || -L "$bundle" ]]; then
      if [[ -x "$lsregister_bin" ]]; then
        "$lsregister_bin" -u "$bundle" >/dev/null 2>&1 || true
      fi
      rm -rf -- "$bundle" || return 1
    fi
  done
}

bootout_swap() {
  launchctl bootout "gui/$(id -u)/$swap_label" >/dev/null 2>&1 || true
}

finish_swap() {
  # Keep build/stage locked until bootout and swap-lock release finish so a
  # queued build_fork never observes a dying swap worker or bootouts a new one.
  trap '' TERM INT HUP
  bootout_swap
  release_lock swap
  release_lock stage
  release_lock build
  exit "$1"
}

attempt_staged_swap() {
  local quiet_count=$1 idle bundle was_frontmost=false deadline escaped result=0
  # Use the same acquisition order as the build. It cannot start while a swap quits the app.
  acquire_lock build 0 || result=$?
  if (( result == 1 )); then return 0; fi
  if (( result != 0 )); then return "$result"; fi
  acquire_lock stage 0 || result=$?
  if (( result != 0 )); then
    release_lock build
    if (( result == 1 )); then return 0; fi
    return "$result"
  fi
  if [[ ! -d "$stage_target" || -e "$manual_stage" ]]; then finish_swap 0; fi

  if ! processes=$(ps -axo pid=,comm=); then
    printf 'Could not inspect Nagi T3 bundle processes; keeping staged app\n' >&2
  elif any_target_running && (( quiet_count < swap_quiet_checks )); then
    # A bundle launched since the idle poll also needs the full quiet window.
    :
  else
    if is_target_frontmost; then was_frontmost=true; fi
    if idle=$(check_idle); then
      trap '' TERM INT HUP
      deadline=$((SECONDS + quit_timeout_sec))
      for bundle in "${target_bundles[@]}"; do
        if is_app_bundle_running "$bundle"; then
          escaped=${bundle//\\/\\\\}
          escaped=${escaped//\"/\\\"}
          osascript -e "if application \"$escaped\" is running then" \
            -e 'ignoring application responses' -e "tell application \"$escaped\" to quit" \
            -e 'end ignoring' -e 'end if' >/dev/null 2>&1 || true
        fi
      done
      while ! processes=$(ps -axo pid=,comm=) || any_target_running; do
        if (( SECONDS >= deadline )); then
          printf 'Timed out waiting for Nagi T3 to quit cleanly; keeping staged app at %s\n' "$stage_target" >&2
          finish_swap 1
        fi
        sleep 0.2
      done
      if ! replace_bundle "$stage_target" "$install_target" || ! remove_legacy_bundles; then
        printf 'Nagi T3 bundle replacement failed\n' >&2
        finish_swap 1
      fi
      if [[ "$was_frontmost" == true ]]; then
        launch_installed || finish_swap 1
      else
        launch_installed -g || finish_swap 1
      fi
      printf 'Installed fork: %s\n' "$install_target"
      finish_swap 0
    fi
    printf '%s\n' "$idle" >&2
  fi
  release_lock stage
  release_lock build
}

run_staged_swap() {
  local quiet_count=0 idle result
  if acquire_lock swap 0; then
    :
  else
    result=$?
    if (( result != 1 )); then return "$result"; fi
    printf 'A staged swap worker already holds the swap lock\n'
    return 0
  fi

  while true; do
    if [[ ! -d "$stage_target" || -e "$manual_stage" ]]; then
      attempt_staged_swap 0
    elif idle=$(check_idle); then
      quiet_count=$((quiet_count + 1))
      if (( quiet_count >= swap_quiet_checks )) ||
        { processes=$(ps -axo pid=,comm=) && ! any_target_running; }; then
        attempt_staged_swap "$quiet_count"
        quiet_count=0
      fi
    else
      quiet_count=0
      printf '%s\n' "$idle" >&2
    fi
    sleep "$swap_poll_sec"
  done
}

xml_escape() {
  local value=$1
  value=${value//&/\&amp;}
  value=${value//</\&lt;}
  value=${value//>/\&gt;}
  printf '%s' "$value"
}

schedule_swap() {
  if is_lock_held swap; then
    printf 'Updated the staged app for the active swap worker: %s\n' "$stage_target"
    return 0
  fi

  local script_path="$swap_runtime_dir/$swap_label.sh"
  local plist_path="$swap_runtime_dir/$swap_label.plist"
  local log_path="$swap_runtime_dir/$swap_label.log"
  local script_temp plist_temp name
  mkdir -p -- "$swap_runtime_dir"
  script_temp=$(mktemp "$script_path.XXXXXX")
  plist_temp=$(mktemp "$plist_path.XXXXXX")
  cp "$source_script" "$script_temp"
  chmod 755 "$script_temp"
  mv -f -- "$script_temp" "$script_path"
  {
    cat <<EOF_PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml_escape "$swap_label")</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$script_path")</string>
    <string>--run-staged-swap</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(xml_escape "$log_path")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$log_path")</string>
  <key>EnvironmentVariables</key>
  <dict>
EOF_PLIST
    for name in HOME PATH T3CODE_HOME T3_ZEN_STATE_DB T3_ZEN_APPLICATIONS_DIR T3_ZEN_STAGE_DIR \
      T3_ZEN_UPDATER_CACHE_DIR T3_ZEN_LOCK_DIR T3_ZEN_SWAP_LABEL T3_ZEN_SWAP_RUNTIME_DIR \
      T3_ZEN_SWAP_POLL_SEC T3_ZEN_SWAP_QUIET_CHECKS T3_ZEN_QUIT_TIMEOUT_SEC \
      T3_ZEN_BUILD_LOCK_TIMEOUT_SEC T3_ZEN_SWAP_POLICY T3_ZEN_USER_IDLE_MIN_SEC \
      T3_ZEN_LSREGISTER; do
      if [[ -n "${!name-}" ]]; then
        printf '    <key>%s</key><string>%s</string>\n' "$name" "$(xml_escape "${!name}")"
      fi
    done
    printf '  </dict>\n</dict>\n</plist>\n'
  } > "$plist_temp"
  mv -f -- "$plist_temp" "$plist_path"
  bootout_swap
  launchctl bootstrap "gui/$(id -u)" "$plist_path"
  printf 'Scheduled auto-restart for %s\n' "$stage_target"
}

build_fork() {
  local output built_app plist plist_buddy bundle_name config entry helper old
  local archives
  source_script="$(cd -- "$(dirname -- "$0")" && pwd)/${0##*/}"
  cd -- "${source_script%/*}/.."
  export PATH="$PWD/node_modules/.bin:$PATH"
  export T3CODE_DESKTOP_UPDATE_REPOSITORY=pingdotgg/t3code

  if ! acquire_lock build "$build_lock_timeout_sec"; then
    printf 'Could not acquire the build lock within %s seconds\n' "$build_lock_timeout_sec" >&2
    return 1
  fi
  mkdir -p release.noindex
  output=$(mktemp -d "$PWD/release.noindex/local-fork.XXXXXX")
  # The override is an executable that receives the output directory as its first argument.
  if [[ -n "${T3_ZEN_BUILD_COMMAND:-}" ]]; then
    "$T3_ZEN_BUILD_COMMAND" "$output"
  else
    # electron-builder writes app-update.yml before signing only for zip and dmg targets.
    node scripts/build-desktop-artifact.ts --platform mac --target zip --arch arm64 --output-dir "$output"
  fi
  shopt -s nullglob
  archives=("$output"/*.zip)
  [[ ${#archives[@]} == 1 ]] || { echo "Expected one desktop archive in $output" >&2; return 1; }
  ditto -x -k "${archives[0]}" "$output"
  built_app="$output/Nagi T3.app"
  [[ -d "$built_app" ]] || { echo "Expected Nagi T3.app in $output" >&2; return 1; }
  config="$built_app/Contents/Resources/app-update.yml"
  for entry in 'provider: github' 'owner: pingdotgg' 'repo: t3code'; do
    grep -Fxq "$entry" "$config" || { echo "Unexpected update feed in $config" >&2; return 1; }
  done

  # Electron resolves its helper relative to the packaged CFBundleName.
  plist="$built_app/Contents/Info.plist"
  plist_buddy=$(command -v PlistBuddy || printf '%s\n' /usr/libexec/PlistBuddy)
  "$plist_buddy" -c "Set :CFBundleDisplayName Nagi T3" "$plist" 2>/dev/null \
    || "$plist_buddy" -c "Add :CFBundleDisplayName string Nagi T3" "$plist"
  bundle_name=$("$plist_buddy" -c "Print :CFBundleName" "$plist")
  [[ "$bundle_name" == "Nagi T3" ]] \
    || { echo "Unexpected CFBundleName '$bundle_name' in $built_app" >&2; return 1; }
  helper="$built_app/Contents/Frameworks/Nagi T3 Helper.app/Contents/MacOS/Nagi T3 Helper"
  [[ -x "$helper" ]] || { echo "Missing executable helper: $helper" >&2; return 1; }
  "$plist_buddy" -c "Delete :CFBundleIconName" "$plist" 2>/dev/null || true
  "$plist_buddy" -c "Set :CFBundleIconFile icon.icns" "$plist" 2>/dev/null \
    || "$plist_buddy" -c "Add :CFBundleIconFile string icon.icns" "$plist"
  if [[ -f "$PWD/assets/fork/t3-zen.icns" ]]; then
    cp "$PWD/assets/fork/t3-zen.icns" "$built_app/Contents/Resources/icon.icns"
    [[ -f "$built_app/Contents/Resources/electron.icns" ]] && cp "$PWD/assets/fork/t3-zen.icns" "$built_app/Contents/Resources/electron.icns"
    rm -f "$built_app/Contents/Resources/Assets.car"
  fi
  codesign --force --deep --sign - "$built_app" >/dev/null 2>&1 \
    || { echo "Failed to re-sign $built_app" >&2; return 1; }
  codesign --verify --deep --strict "$built_app" \
    || { echo "Signature check failed for $built_app" >&2; return 1; }

  for old in "$PWD"/release.noindex/local-fork.*; do
    if [[ "$old" != "$output" ]]; then rm -rf -- "$old"; fi
  done
  rm -rf -- "$updater_cache_dir"

  mkdir -p -- "$applications_dir" "$stage_dir"
  cleanup_stage_temp=true
  rm -rf -- "$stage_temp"
  ditto "$built_app" "$stage_temp"
  if ! acquire_lock stage "$build_lock_timeout_sec"; then
    printf 'Could not acquire the stage lock\n' >&2
    return 1
  fi
  processes=$(ps -axo pid=,comm=)
  if any_target_running; then
    if [[ "$auto_restart" == false ]]; then : > "$manual_stage"; fi
    replace_bundle "$stage_temp" "$stage_target"
    if [[ "$auto_restart" == true ]]; then
      rm -f -- "$manual_stage"
      schedule_swap
    else
      printf 'Built fork (staged because T3 is running): %s\n' "$stage_target"
    fi
  else
    replace_bundle "$stage_temp" "$install_target"
    remove_legacy_bundles
    rm -rf -- "$stage_target"
    rm -f -- "$manual_stage"
    printf 'Installed fork: %s\n' "$install_target"
    if [[ "$auto_restart" == true ]]; then
      launch_installed
    fi
  fi
  printf 'Built fork: %s\n' "$built_app"
}

main() {
  if [[ $# == 1 && "$1" == --check-idle ]]; then
    check_idle
    return
  fi

  local mode=build arg
  auto_restart=true
  if [[ $# == 1 && "$1" == --run-staged-swap ]]; then
    mode=swap
  else
    for arg in "$@"; do
      case "$arg" in
        --no-restart) auto_restart=false ;;
        --restart) auto_restart=true ;;
        *) printf 'Unknown option: %s\n' "$arg" >&2; return 2 ;;
      esac
    done
  fi
  [[ "$build_lock_timeout_sec" =~ ^(0|[1-9][0-9]{0,8})$ &&
    "$quit_timeout_sec" =~ ^[1-9][0-9]{0,8}$ && "$swap_quiet_checks" =~ ^[1-9][0-9]{0,8}$ &&
    "$swap_poll_sec" =~ ^[0-9]+([.][0-9]+)?$ ]] || { echo 'Invalid T3 Zen timeout or poll count' >&2; return 2; }
  (umask 077; mkdir -p -- "$lock_root")
  [[ -O "$lock_root" && ! -L "$lock_root" ]] || { echo 'Unsafe T3 Zen lock directory' >&2; return 2; }
  trap cleanup EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if [[ "$mode" == swap ]]; then run_staged_swap; else build_fork; fi
}

main "$@"
