#!/usr/bin/env bash
# Never run this against a local desktop or existing user's D-Bus.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
[[ ${GITHUB_HEAD_REF:-} == codex/p0-credential-linux-evaluation-dec28 ]]
: "${RUNNER_TEMP:?}"
[[ $(df -Pk "$RUNNER_TEMP" | awk 'END{print $4}') -ge 20971520 ]] || { echo 'Insufficient evaluation disk'; exit 1; }
for tool in dbus-daemon dbus-monitor gdbus gnome-keyring-daemon stdbuf timeout; do command -v "$tool" >/dev/null || exit 1; done
base=$(mktemp -d "$RUNNER_TEMP/cb-credential-fixture.XXXXXXXX")
root=$(cd -- "$(dirname -- "$0")" && pwd)
mkdir -m 700 "$base/home" "$base/config" "$base/cache" "$base/data" "$base/runtime" "$base/tmp" "$base/target"
bus_pid= daemon_pid= monitor_pid=
stop_owned() {
  local pid=$1
  kill "$pid" 2>/dev/null || true
  for _ in {1..50}; do if ! kill -0 "$pid" 2>/dev/null; then break; fi; sleep .1; done
  if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
  wait "$pid" 2>/dev/null || true
  ! kill -0 "$pid" 2>/dev/null
}
cleanup() {
  local status=$?
  for pid in "$monitor_pid" "$daemon_pid" "$bus_pid"; do
    if [[ -n $pid ]]; then stop_owned "$pid" || status=1; fi
  done
  # Only this mktemp-created private fixture directory, never a real profile.
  rm -rf -- "$base" || status=1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
# Compile, with no product manifest or lock and no app process.
build_env=(env -i PATH="$PATH" LANG=C HOME="$base/home" CARGO_HOME="$base/cargo" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" CARGO_TARGET_DIR="$base/target" CARGO_REGISTRIES_CRATES_IO_PROTOCOL=sparse)
for variant in old new; do
  "${build_env[@]}" cargo +1.93.1 build --locked --manifest-path "$root/$variant/Cargo.toml"
done
old="$base/target/debug/credential-compat-old"
new="$base/target/debug/credential-compat-new"
# Negative-control candidate is isolated by name and feature; restore normal
# binary before tests so no broadened search is in the baseline client.
cp "$new" "$base/new-normal"
"${build_env[@]}" cargo +1.93.1 build --locked --features mutation-global-legacy --manifest-path "$root/new/Cargo.toml"
cp "$new" "$base/new-mutant"
new="$base/new-normal"
# A private custom bus with no service-activation directories. No default or
# inherited session bus, no host system bus, no display, no agent environment.
cat > "$base/bus.xml" <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=$base/bus.sock</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/><allow eavesdrop="true"/></policy></busconfig>
XML
isolated=(env -i PATH=/usr/bin:/bin LANG=C GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=github-hosted CB_CREDENTIAL_FIXTURE_ROOT="$base" HOME="$base/home" XDG_CONFIG_HOME="$base/config" XDG_CACHE_HOME="$base/cache" XDG_DATA_HOME="$base/data" XDG_RUNTIME_DIR="$base/runtime" TMPDIR="$base/tmp" DBUS_SESSION_BUS_ADDRESS="unix:path=$base/bus.sock" DBUS_SYSTEM_BUS_ADDRESS="unix:path=$base/nonexistent-system-bus")
"${isolated[@]}" dbus-daemon --nofork --config-file="$base/bus.xml" >"$base/bus.log" 2>&1 & bus_pid=$!
for _ in {1..100}; do [[ -S $base/bus.sock ]] && break; kill -0 "$bus_pid"; sleep .1; done
[[ -S $base/bus.sock ]]
name_state() { "${isolated[@]}" gdbus call --address "unix:path=$base/bus.sock" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.freedesktop.secrets; }
name_owned() { [[ $(name_state) == '(true,)' ]]; }
start_daemon() {
  # Use a fresh owned control directory on each daemon restart; persistent
  # collection data remains in the same isolated HOME/XDG data.
  local control; control=$(mktemp -d "$base/runtime/control.XXXXXXXX")
  [[ $(name_state) == '(false,)' ]]
  # Password and all identifiers are fictional constants; not credentials from environment.
  "${isolated[@]}" gnome-keyring-daemon --foreground --components=secrets --control-directory="$control" --unlock <<< 'fixture-password-only' >"$base/daemon.log" 2>&1 & daemon_pid=$!
  for _ in {1..100}; do if name_owned; then return 0; fi; kill -0 "$daemon_pid"; sleep .1; done
  echo 'Private GNOME service did not start'; return 1
}
stop_daemon() {
  stop_owned "$daemon_pid"; daemon_pid=
  for _ in {1..100}; do if [[ $(name_state) == '(false,)' ]]; then return 0; fi; sleep .1; done
  echo 'Private service did not stop'; return 1
}
checks=0
# Synchronize against the monitor before/after each actual client operation.
# GetId is a harmless call on this PRIVATE bus and is separately matched.
# The client's synchronous calls complete before the trailing barrier, so
# delayed lines from the previous command cannot satisfy the next one.
marker() {
  local previous current
  previous=$(grep -c 'member=GetId' "$base/handshakes" || true)
  # Exactly one marker in flight, not a loop that can leave pending markers.
  "${isolated[@]}" gdbus call --address "unix:path=$base/bus.sock" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetId >/dev/null
  for _ in {1..30}; do
    current=$(grep -c 'member=GetId' "$base/handshakes" || true)
    [[ $current -gt $previous ]] && return 0
    sleep .1
  done
  echo 'Monitor barrier not observed'; return 1
}
expect() {
  local label=$1 wanted=$2 rc=0 client=$3 before after dh_before dh_after; shift 3
  marker
  before=$(grep -c 'member=OpenSession' "$base/handshakes" || true)
  dh_before=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$base/handshakes" || true)
  # No raw secret/output logged. Timeout is not an accepted storage error.
  "${isolated[@]}" timeout --kill-after=2 15 "$client" "$@" >/dev/null 2>&1 || rc=$?
  [[ $rc == "$wanted" ]] || { printf 'FAIL %s (expected %s got %s)\n' "$label" "$wanted" "$rc"; return 1; }
  marker
  after=$(grep -c 'member=OpenSession' "$base/handshakes" || true)
  dh_after=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$base/handshakes" || true)
  [[ $((after-before)) == "$((dh_after-dh_before))" ]] || { echo "FAIL non-DH session for $label"; return 1; }
  if [[ -n $daemon_pid ]]; then
    [[ $after -gt $before ]] || { echo "FAIL no actual OpenSession for $label"; return 1; }
  fi
  checks=$((checks+1)); printf 'PASS %s\n' "$label"
}
start_daemon
# Monitor only OpenSession method arguments, no secret value traffic; each
# operation must negotiate DH (the public DH value is discarded, never logged).
"${isolated[@]}" stdbuf -oL dbus-monitor --address "unix:path=$base/bus.sock" "type='method_call',interface='org.freedesktop.Secret.Service',member='OpenSession'" "type='method_call',interface='org.freedesktop.DBus',member='GetId'" >"$base/handshakes" 2>/dev/null & monitor_pid=$!
# dbus-monitor announces its connection as a signal before receiving calls.
# Do not start test traffic until that visible readiness signal arrives.
for _ in {1..30}; do
  grep -q 'member=NameAcquired' "$base/handshakes" && break
  kill -0 "$monitor_pid"; sleep .1
done
# A one-shot barrier is the definitive readiness check; fail closed here.
marker
expect old-missing 3 "$old" get fixture-absent unused
expect new-missing 3 "$new" get fixture-absent unused
expect old-create 0 "$old" set fixture-normal first
expect explicit-store-read-old 0 "$new" explicit-get fixture-normal first
expect new-read-old 0 "$new" get fixture-normal first
expect new-overwrite 0 "$new" set fixture-normal second
expect old-read-new 0 "$old" get fixture-normal second
expect new-create 0 "$new" set fixture-new third
expect old-read-new-created 0 "$old" get fixture-new third
expect old-overwrite-new 0 "$old" set fixture-new fourth
expect new-read-old-overwrite 0 "$new" get fixture-new fourth
expect seed-other-collection 0 "$new" seed-decoy fixture-only-decoy decoy
expect old-does-not-read-decoy 3 "$old" get fixture-only-decoy decoy
expect new-does-not-read-decoy 3 "$new" get fixture-only-decoy decoy
expect old-does-not-delete-decoy 3 "$old" delete fixture-only-decoy unused
expect new-does-not-delete-decoy 3 "$new" delete fixture-only-decoy unused
expect decoy-still-intact 0 "$new" check-decoy fixture-only-decoy decoy
# Mutation proof: widened lookup must violate the real same test case. The
# mutant runs only against disposable fixture and reads synthetic decoy data.
expect mutation-proves-broadened-lookup-wrong 0 "$base/new-mutant" get fixture-only-decoy decoy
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
expect old-ambiguous 5 "$old" get fixture-duplicate unused
expect new-ambiguous 5 "$new" get fixture-duplicate unused
expect old-ambiguous-write 5 "$old" set fixture-duplicate blocked
expect new-ambiguous-write 5 "$new" set fixture-duplicate blocked
expect old-ambiguous-delete 5 "$old" delete fixture-duplicate unused
expect new-ambiguous-delete 5 "$new" delete fixture-duplicate unused
expect duplicate-default-intact 0 "$new" check-default-exact fixture-duplicate first
expect duplicate-session-intact 0 "$new" check-session-exact fixture-duplicate second
# A stopped daemon cannot auto-activate: backend error must not be absence.
stop_daemon
expect old-unavailable 4 "$old" get fixture-normal unused
expect new-unavailable 4 "$new" get fixture-normal unused
expect old-unavailable-write 4 "$old" set fixture-normal blocked
expect new-unavailable-write 4 "$new" set fixture-normal blocked
start_daemon
# Fresh daemon and separate clients: prove actual synthetic store persistence.
expect old-read-after-restart 0 "$old" get fixture-normal second
expect new-read-after-restart 0 "$new" get fixture-new fourth
expect old-delete-new 0 "$old" delete fixture-new unused
expect new-confirm-absent 3 "$new" get fixture-new unused
expect new-delete-old 0 "$new" delete fixture-normal unused
expect old-confirm-absent 3 "$old" get fixture-normal unused
stop_owned "$monitor_pid"; monitor_pid=
# Every observed OpenSession must carry the encrypted algorithm. Fail if
# no observed call or unexpected/plain algorithm, not a mock API assertion.
verify_handshakes() {
local file=$1 methods algorithms
methods=$(grep -c 'member=OpenSession' "$file" || true)
algorithms=$(grep -c 'string "dh-ietf1024-sha256-aes128-cbc-pkcs7"' "$file" || true)
[[ $methods -ge 30 && $methods == "$algorithms" ]] || return 1
printf 'PASS encrypted OpenSession count=%s; checks=%s\n' "$methods" "$checks"
}
verify_handshakes "$base/handshakes" || { echo 'Encrypted session evidence incomplete'; exit 1; }
# Parser negative control: append a synthetic plaintext negotiation record,
# never negotiate plaintext or send credential data to a real service.
cp "$base/handshakes" "$base/handshakes-negative"
printf 'member=OpenSession\nstring "plain"\n' >> "$base/handshakes-negative"
if verify_handshakes "$base/handshakes-negative"; then echo 'FAIL plaintext evidence accepted'; exit 1; fi
echo 'PASS plaintext evidence rejected'
