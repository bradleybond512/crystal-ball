#!/usr/bin/env bash
# Never run against a local desktop or existing user's D-Bus.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
[[ ${GITHUB_HEAD_REF:-} == codex/p0-credential-exact-lock-evaluation-dec28 ]]
: "${RUNNER_TEMP:?}"
[[ $(df -Pk "$RUNNER_TEMP" | awk 'END{print $4}') -ge 20971520 ]] || { echo 'Insufficient evaluation disk'; exit 1; }
for tool in dbus-daemon dbus-monitor gdbus gnome-keyring-daemon stdbuf timeout python3; do command -v "$tool" >/dev/null || exit 1; done
root=$(cd -- "$(dirname -- "$0")" && pwd)
build_root=$(mktemp -d "$RUNNER_TEMP/cb-credential-build.XXXXXXXX")
owned_roots=("$build_root")
bus_pid= daemon_pid= monitor_pid= profile_pid=
stop_owned() {
  local pid=$1
  kill "$pid" 2>/dev/null || true
  for _ in {1..50}; do if ! kill -0 "$pid" 2>/dev/null; then break; fi; sleep .1; done
  if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
  wait "$pid" 2>/dev/null || true
  ! kill -0 "$pid" 2>/dev/null
}
cleanup() {
  local status=$? pid path
  for pid in "$profile_pid" "$monitor_pid" "$daemon_pid" "$bus_pid"; do
    if [[ -n $pid ]]; then stop_owned "$pid" || status=1; fi
  done
  # Only this job's mktemp-owned fixture/build directories, never a real profile.
  for path in "${owned_roots[@]}"; do rm -rf -- "$path" || status=1; done
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir -m 700 "$build_root/home" "$build_root/target"
build_env=(env -i PATH="$PATH" LANG=C HOME="$build_root/home" CARGO_HOME="$build_root/cargo" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_TARGET_DIR="$build_root/target" CARGO_REGISTRIES_CRATES_IO_PROTOCOL=sparse)
"${build_env[@]}" rustc -Vv | tee "$build_root/rustc-version"
grep -Fxq 'release: 1.93.1' "$build_root/rustc-version"
grep -Fxq 'host: x86_64-unknown-linux-gnu' "$build_root/rustc-version"
"${build_env[@]}" rustc --print cfg -C debug-assertions=no --target x86_64-unknown-linux-gnu | tee "$build_root/target-cfg"
for cfg in 'target_os="linux"' 'target_arch="x86_64"' 'target_env="gnu"' 'target_pointer_width="64"' 'target_endian="little"' 'unix'; do grep -Fxq "$cfg" "$build_root/target-cfg"; done
! grep -Fxq debug_assertions "$build_root/target-cfg"
printf 'libdbus version: '; pkg-config --modversion dbus-1
"${build_env[@]}" python3 "$root/verify_graph.py"
for variant in old new; do
  "${build_env[@]}" cargo build --release --locked --target x86_64-unknown-linux-gnu --manifest-path "$root/$variant/Cargo.toml"
done
old="$build_root/target/x86_64-unknown-linux-gnu/release/credential-compat-old"
new="$build_root/target/x86_64-unknown-linux-gnu/release/credential-exact-production"
cp "$new" "$build_root/new-normal"; new="$build_root/new-normal"
# Portable actual production helper tests compile with the real adapter; no
# store is contacted by any test. Runtime clients above use release profile.
"${build_env[@]}" cargo test --locked --target x86_64-unknown-linux-gnu --manifest-path "$root/new/Cargo.toml" -- --test-threads=1
# Negative control: mutate ONLY a throwaway copy of exact production source,
# build separately and use it ONLY on synthetic private D-Bus decoy data.
cp -R "$root/new" "$build_root/mutant"
python3 - "$build_root/mutant/src/credential_store.rs" <<'PY'
import sys
p=sys.argv[1]
s=open(p).read()
a='''let found = default
                        .search_items(attributes(&self.service, &self.user, false))
                        .map_err(decode_error)?;'''
b='''let found = service
                        .search_items(attributes(&self.service, &self.user, false))
                        .map_err(decode_error)?;
                    let found = found.unlocked.into_iter().chain(found.locked.into_iter());'''
assert s.count(a)==1
open(p,'w').write(s.replace(a,b))
PY
"${build_env[@]}" cargo build --release --locked --target x86_64-unknown-linux-gnu --manifest-path "$build_root/mutant/Cargo.toml"
cp "$build_root/target/x86_64-unknown-linux-gnu/release/credential-exact-production" "$build_root/new-mutant"
# Recheck the baseline sources and graphs after compilation/mutation.
"${build_env[@]}" python3 "$root/verify_graph.py"
checks=0; unverified=0; total_handshakes=0; online_operations=0
note_unverified() { unverified=$((unverified+1)); printf 'UNVERIFIED %s\n' "$1"; }
# Each phase owns a separate synthetic HOME and private bus. No service
# activation directories, inherited session/system bus, or display.
start_profile() {
  base=$(mktemp -d "$RUNNER_TEMP/cb-credential-fixture.XXXXXXXX")
  owned_roots+=("$base")
  mkdir -m 700 "$base/home" "$base/config" "$base/cache" "$base/data" "$base/runtime" "$base/tmp"
  cat > "$base/bus.xml" <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=$base/bus.sock</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/><allow eavesdrop="true"/></policy></busconfig>
XML
  isolated=(env -i PATH=/usr/bin:/bin LANG=C GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted CB_CREDENTIAL_FIXTURE_ROOT="$base" HOME="$base/home" XDG_CONFIG_HOME="$base/config" XDG_CACHE_HOME="$base/cache" XDG_DATA_HOME="$base/data" XDG_RUNTIME_DIR="$base/runtime" TMPDIR="$base/tmp" DBUS_SESSION_BUS_ADDRESS="unix:path=$base/bus.sock" DBUS_SYSTEM_BUS_ADDRESS="unix:path=$base/nonexistent-system-bus")
  "${isolated[@]}" dbus-daemon --nofork --config-file="$base/bus.xml" >"$base/bus.log" 2>&1 & bus_pid=$!
  for _ in {1..100}; do [[ -S $base/bus.sock ]] && break; kill -0 "$bus_pid" || return 1; sleep .1; done
  [[ -S $base/bus.sock ]]
}
name_state() { "${isolated[@]}" timeout --kill-after=2 5 gdbus call --address "unix:path=$base/bus.sock" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.freedesktop.secrets; }
start_daemon() {
  local mode=$1 control
  control=$(mktemp -d "$base/runtime/control.XXXXXXXX")
  [[ $(name_state) == '(false,)' ]] || return 1
  case "$mode" in
    strong) printf '%s' 'fixture-password-only' > "$base/unlock-input" ;;
    # Only a separate disposable synthetic no-prompt locked-success control.
    # GNOME's stdin reader treats zero input as no password; NUL is a non-null
    # buffer containing an empty C string. No real credential or persistence
    # claim is made for this phase, and it is removed at teardown.
    empty) printf '\0' > "$base/unlock-input" ;;
    missing) : ;;
    *) return 1 ;;
  esac
  if [[ $mode == missing ]]; then
    "${isolated[@]}" gnome-keyring-daemon --foreground --components=secrets --control-directory="$control" >"$base/daemon.log" 2>&1 & daemon_pid=$!
  else
    "${isolated[@]}" gnome-keyring-daemon --foreground --components=secrets --control-directory="$control" --unlock <"$base/unlock-input" >"$base/daemon.log" 2>&1 & daemon_pid=$!
  fi
  for _ in {1..100}; do if [[ $(name_state) == '(true,)' ]]; then return 0; fi; kill -0 "$daemon_pid" || return 1; sleep .1; done
  echo 'Private GNOME service did not start'; return 1
}
stop_daemon() {
  [[ -n $daemon_pid ]] || return 0
  stop_owned "$daemon_pid" || return 1; daemon_pid=
  for _ in {1..100}; do if [[ $(name_state) == '(false,)' ]]; then return 0; fi; sleep .1; done
  echo 'Private service did not stop'; return 1
}
profile_count() { awk -v method="$1" '$1=="mc" && $NF==method { n++ } END{print n+0}' "$base/profile"; }
marker() {
  local previous current before_profile after_profile
  previous=$(grep -c 'member=GetId' "$base/handshakes" || true)
  before_profile=$(profile_count GetId)
  "${isolated[@]}" timeout --kill-after=2 5 gdbus call --address "unix:path=$base/bus.sock" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetId >/dev/null || return 1
  for _ in {1..30}; do
    current=$(grep -c 'member=GetId' "$base/handshakes" || true); after_profile=$(profile_count GetId)
    [[ $current -gt $previous && $after_profile -gt $before_profile ]] && return 0
    sleep .1
  done
  echo 'Monitor barriers not observed'; return 1
}
start_monitors() {
  # DH algorithm only; no secret content methods on this body monitor.
  "${isolated[@]}" stdbuf -oL dbus-monitor --address "unix:path=$base/bus.sock" "type='method_call',interface='org.freedesktop.Secret.Service',member='OpenSession'" "type='method_call',interface='org.freedesktop.DBus',member='GetId'" >"$base/handshakes" 2>/dev/null & monitor_pid=$!
  # Header-only profile monitor observes operations/prompt counts, no bodies.
  "${isolated[@]}" stdbuf -oL dbus-monitor --profile --address "unix:path=$base/bus.sock" "type='method_call',interface='org.freedesktop.Secret.Service',member='Unlock'" "type='method_call',interface='org.freedesktop.Secret.Collection',member='CreateItem'" "type='method_call',interface='org.freedesktop.Secret.Prompt',member='Prompt'" "type='method_call',interface='org.freedesktop.Secret.Prompt',member='Dismiss'" "type='method_call',interface='org.freedesktop.DBus',member='GetId'" >"$base/profile" 2>/dev/null & profile_pid=$!
  for _ in {1..30}; do
    grep -q 'member=NameAcquired' "$base/handshakes" && grep -q '^#' "$base/profile" && break
    kill -0 "$monitor_pid" && kill -0 "$profile_pid" || return 1; sleep .1
  done
  marker
}
verify_handshakes() {
  local file=$1 methods algorithms
  methods=$(grep -c 'member=OpenSession' "$file" || true)
  algorithms=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$file" || true)
  [[ $methods -gt 0 && $methods == "$algorithms" ]]
}
end_profile() {
  stop_daemon || return 1
  if [[ -n $profile_pid ]]; then stop_owned "$profile_pid" || return 1; profile_pid=; fi
  if [[ -n $monitor_pid ]]; then stop_owned "$monitor_pid" || return 1; monitor_pid=; fi
  if [[ -s $base/handshakes ]]; then
    verify_handshakes "$base/handshakes" || { echo 'Encrypted session evidence incomplete'; return 1; }
    local methods; methods=$(grep -c 'member=OpenSession' "$base/handshakes" || true)
    total_handshakes=$((total_handshakes+methods))
    cp "$base/handshakes" "$base/handshakes-negative"
    printf 'member=OpenSession\nstring "plain"\n' >> "$base/handshakes-negative"
    if verify_handshakes "$base/handshakes-negative"; then echo 'FAIL plaintext trace accepted'; return 1; fi
    echo 'PASS plaintext trace negative control rejected'
  fi
  stop_owned "$bus_pid" || return 1; bus_pid=
}
# Record actual per-command encrypted sessions and header-only operation counts.
last_rc=0; last_unlock=0; last_create=0; last_prompt=0; last_dismiss=0
execute() {
  local client=$1 before after dh_before dh_after u c p d; shift
  marker || return 1
  before=$(grep -c 'member=OpenSession' "$base/handshakes" || true)
  dh_before=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$base/handshakes" || true)
  u=$(profile_count Unlock); c=$(profile_count CreateItem); p=$(profile_count Prompt); d=$(profile_count Dismiss)
  last_rc=0
  "${isolated[@]}" timeout --kill-after=2 15 "$client" "$@" >/dev/null 2>&1 || last_rc=$?
  marker || return 1
  after=$(grep -c 'member=OpenSession' "$base/handshakes" || true)
  dh_after=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$base/handshakes" || true)
  [[ $((after-before)) == "$((dh_after-dh_before))" ]] || { echo 'FAIL non-DH session'; return 1; }
  if [[ -n $daemon_pid ]]; then
    [[ $after -gt $before ]] || { echo 'FAIL no actual OpenSession'; return 1; }
    online_operations=$((online_operations+1))
  fi
  last_unlock=$(($(profile_count Unlock)-u)); last_create=$(($(profile_count CreateItem)-c)); last_prompt=$(($(profile_count Prompt)-p)); last_dismiss=$(($(profile_count Dismiss)-d))
}
pass() { checks=$((checks+1)); printf 'PASS %s\n' "$1"; }
expect() {
  local label=$1 wanted=$2 client=$3; shift 3
  execute "$client" "$@" || return 1
  [[ $last_rc == "$wanted" ]] || { printf 'FAIL %s (expected %s got %s)\n' "$label" "$wanted" "$last_rc"; return 1; }
  pass "$label"
}
no_effect() { [[ $last_unlock == 0 && $last_create == 0 && $last_prompt == 0 ]] || { echo 'FAIL unexpected unlock/create/prompt'; return 1; }; }
expect_storage_error() {
  local label=$1 client=$2; shift 2
  execute "$client" "$@" || return 1
  [[ $last_rc == 4 || $last_rc == 9 || $last_rc == 10 || $last_rc == 11 || $last_rc == 12 ]] || { printf 'FAIL %s: expected storage error not absence, got %s\n' "$label" "$last_rc"; return 1; }
  pass "$label (error class $last_rc)"
}
start_profile; start_daemon strong; start_monitors
expect old-missing 3 "$old" get fixture-absent unused
expect new-missing 3 "$new" get fixture-absent unused
expect old-create 0 "$old" set fixture-normal first
expect new-read-old 0 "$new" get fixture-normal first
expect new-overwrite 0 "$new" set fixture-normal second
expect old-read-new 0 "$old" get fixture-normal second
expect new-create-unlocked 0 "$new" set fixture-new third
[[ $last_unlock == 0 && $last_prompt == 0 && $last_create == 1 ]]; pass unlocked-first-create-no-unlock-or-prompt
expect old-read-new-created 0 "$old" get fixture-new third
expect old-overwrite-new 0 "$old" set fixture-new fourth
expect new-read-old-overwrite 0 "$new" get fixture-new fourth
expect seed-other-collection 0 "$new" seed-decoy fixture-only-decoy decoy
expect old-does-not-read-decoy 3 "$old" get fixture-only-decoy decoy
expect new-does-not-read-decoy 3 "$new" get fixture-only-decoy decoy
expect old-does-not-delete-decoy 3 "$old" delete fixture-only-decoy unused
expect new-does-not-delete-decoy 3 "$new" delete fixture-only-decoy unused
expect decoy-still-intact 0 "$new" check-decoy fixture-only-decoy decoy
expect mutation-proves-broadened-lookup-wrong 0 "$build_root/new-mutant" get fixture-only-decoy decoy
expect baseline-restored 3 "$new" get fixture-only-decoy decoy
expect seed-legacy 0 "$new" seed-legacy fixture-legacy legacy
expect seed-legacy-decoy 0 "$new" seed-decoy fixture-legacy decoy
expect old-read-legacy 0 "$old" get fixture-legacy legacy
expect new-read-legacy 0 "$new" get fixture-legacy legacy
expect new-overwrite-legacy 0 "$new" set fixture-legacy changed
expect old-read-overwritten-legacy 0 "$old" get fixture-legacy changed
expect new-delete-legacy 0 "$new" delete fixture-legacy unused
expect old-no-decoy-after-delete 3 "$old" get fixture-legacy decoy
expect new-no-decoy-after-delete 3 "$new" get fixture-legacy decoy
expect legacy-decoy-still-intact 0 "$new" check-decoy fixture-legacy decoy
expect seed-exact-decoy 0 "$new" seed-exact-decoy fixture-priority exact
expect seed-default-legacy 0 "$new" seed-legacy fixture-priority legacy
expect old-exact-first 0 "$old" get fixture-priority exact
expect new-exact-first 0 "$new" get fixture-priority exact
expect old-create-duplicate-base 0 "$old" set fixture-duplicate first
expect seed-exact-duplicate 0 "$new" seed-exact-decoy fixture-duplicate second
for op in get set delete; do
  expect "old-ambiguous-$op" 5 "$old" "$op" fixture-duplicate unused; no_effect
  expect "new-ambiguous-$op" 5 "$new" "$op" fixture-duplicate unused; no_effect
done
expect duplicate-default-intact 0 "$new" check-default-exact fixture-duplicate first
expect duplicate-session-intact 0 "$new" check-session-exact fixture-duplicate second
# Invalid bytes, if the real synthetic provider accepts them, must NOT be absence.
execute "$new" seed-invalid fixture-invalid unused
if [[ $last_rc == 0 ]]; then
  pass seed-invalid-bytes
  expect old-invalid-utf8 8 "$old" get fixture-invalid unused
  expect new-invalid-utf8 8 "$new" get fixture-invalid unused
else note_unverified "provider rejected invalid-byte seed (status $last_rc)"; fi
# Legacy locked item: do not proactively unlock. Mixed locked/exact duplicate
# must be rejected without unlocking/creating, and session decoy is untouched.
expect seed-locked-legacy 0 "$new" seed-legacy fixture-locked-legacy legacy
expect lock-strong-default 0 "$new" lock-default fixture-unused unused
expect confirm-mixed-duplicate 0 "$new" mixed-duplicate fixture-duplicate unused
for op in get set delete; do
  expect "old-mixed-ambiguous-$op" 5 "$old" "$op" fixture-duplicate unused; no_effect
  expect "new-mixed-ambiguous-$op" 5 "$new" "$op" fixture-duplicate unused; no_effect
done
expect mixed-session-intact 0 "$new" check-session-exact fixture-duplicate second
expect_storage_error old-locked-legacy-no-unlock "$old" get fixture-locked-legacy unused; no_effect
expect_storage_error new-locked-legacy-no-unlock "$new" get fixture-locked-legacy unused; no_effect
# Headless strong fixture may return an actual prompt denial/error, or fail to
# complete without a display. A timeout is NOT accepted as a denied result.
execute "$new" set fixture-denied-first-write unused
printf 'Locked first-write observation: status=%s Unlock=%s Prompt=%s Dismiss=%s CreateItem=%s\n' "$last_rc" "$last_unlock" "$last_prompt" "$last_dismiss" "$last_create"
if [[ $last_rc == 4 || $last_rc == 9 || $last_rc == 10 || $last_rc == 11 || $last_rc == 12 ]]; then
  [[ $last_unlock -le 1 && $last_create == 0 && $last_prompt -le 1 ]]
  if [[ $last_unlock == 1 ]]; then pass locked-first-write-provider-error-no-retry-or-create
  else note_unverified 'provider failed before first-write unlock; no create observed'; fi
  if [[ $last_rc == 10 && $last_prompt == 1 ]]; then pass isolated-provider-returned-prompt-dismissed-no-repeat
  else note_unverified 'interactive denial/dismissal not established by provider result'; fi
elif [[ $last_rc == 124 || $last_rc == 137 ]]; then
  [[ $last_unlock -le 1 && $last_create == 0 && $last_prompt -le 1 ]]; note_unverified 'headless prompt did not complete; timeout is not denial proof'
else
  echo "FAIL unexpected locked first-write result $last_rc"; exit 1
fi
# Stopped provider cannot auto-activate; distinguish unavailable vs absent.
stop_daemon
expect old-unavailable 4 "$old" get fixture-normal unused
expect new-unavailable 4 "$new" get fixture-normal unused
expect old-unavailable-write 4 "$old" set fixture-normal blocked
expect new-unavailable-write 4 "$new" set fixture-normal blocked
start_daemon strong
expect old-read-after-restart 0 "$old" get fixture-normal second
expect new-read-after-restart 0 "$new" get fixture-new fourth
expect duplicate-default-intact-after-restart 0 "$new" check-default-exact fixture-duplicate first
expect locked-legacy-intact-after-restart 0 "$old" get fixture-locked-legacy legacy
expect denied-item-not-created 3 "$new" get fixture-denied-first-write unused
expect old-delete-new 0 "$old" delete fixture-new unused
expect new-confirm-absent 3 "$new" get fixture-new unused
expect new-delete-old 0 "$new" delete fixture-normal unused
expect old-confirm-absent 3 "$old" get fixture-normal unused
end_profile
# Missing default collection in a separate no-login, fully disposable store.
start_profile; start_daemon missing; start_monitors
execute "$new" default-missing fixture-unused unused
if [[ $last_rc == 0 ]]; then
  pass missing-default-fixture-confirmed
  expect_storage_error old-missing-default-not-absence "$old" get fixture-absent unused; no_effect
  expect_storage_error new-missing-default-not-absence "$new" get fixture-absent unused; no_effect
  expect_storage_error new-missing-default-no-created-fallback "$new" set fixture-absent unused; no_effect
else note_unverified 'provider created a default collection without login'; fi
end_profile
# Empty-password synthetic success-only control, distinct from strong persistent
# fixture. This cannot establish interactive authorization or at-rest security.
start_profile
if start_daemon empty; then
  start_monitors
  execute "$new" lock-default fixture-unused unused
  if [[ $last_rc == 0 ]]; then
    pass empty-fixture-confirmed-locked
    execute "$new" set fixture-empty-success new-value
    if [[ $last_rc == 0 ]]; then
      [[ $last_unlock == 1 && $last_create == 1 && $last_prompt == 0 ]]; pass locked-success-unlock-once-no-prompt
      expect old-read-new-locked-created 0 "$old" get fixture-empty-success new-value
      expect old-delete-new-locked-created 0 "$old" delete fixture-empty-success unused
      expect new-confirm-absent-after-locked-created 3 "$new" get fixture-empty-success unused
    elif [[ $last_rc == 4 || $last_rc == 9 || $last_rc == 10 || $last_rc == 11 || $last_rc == 12 || $last_rc == 124 || $last_rc == 137 ]]; then
      [[ $last_unlock -le 1 && $last_create == 0 && $last_prompt -le 1 ]]; note_unverified "noninteractive locked-success unavailable (status $last_rc)"
    else echo "FAIL unexpected empty locked-first-write result $last_rc"; exit 1; fi
  else note_unverified 'provider cannot expose locked empty-password collection'; fi
  end_profile
else
  note_unverified 'provider could not initialize disposable empty-password fixture'
  end_profile
fi
# No actual interactive authorized prompt or post-lookup state-query injection
# is claimed; pure production policy tests cover state-error propagation only.
note_unverified 'interactive human-authorized/denied prompt not exercised; provider errors only'
note_unverified 'post-lookup provider state-query injection not exercised; actual production portable helper covers propagation'
printf 'RESULT checks=%s encrypted_OpenSession=%s unverified=%s\n' "$checks" "$total_handshakes" "$unverified"
[[ $checks -ge 55 && $total_handshakes -ge "$online_operations" ]]
