# A folder change creates a new SSH session. Do not depend on the old TTY,
# or attach to another client's server just because it has the same name.
running_server() {
  local pid args
  [[ -s "$SERVER_PIDFILE" && -s "$SERVER_TOKENFILE" && -s "$SERVER_LOGFILE" ]] || return 1
  pid="$(cat "$SERVER_PIDFILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  args="$(ps -ww -p "$pid" -o args= 2>/dev/null)" || return 1
  [[ "$args" == *"$1"* && "$args" == *"--connection-token-file $SERVER_TOKENFILE"* ]]
}

release_install_lock() {
  if [[ "$INSTALL_LOCKED" == yes ]]; then
    flock -u 8 2>/dev/null || true
    INSTALL_LOCKED=no
  fi
  exec 8>&-
}

release_lock() {
  release_install_lock
  if [[ "${LOCKED:-}" == yes ]]; then
    flock -u 9 2>/dev/null || true
    exec 9>&-
    LOCKED=no
  fi
}

report_ready() {
  release_lock
  print_install_results 0
  if (( SCRIPT_PREVENT_EXIT )); then
    while true; do sleep 150; printf ' '; done
  fi
  exit 0
}

try_reconnect() {
  local root="$SERVER_DIR" endpoint token
  if [[ ! -f "$SERVER_SCRIPT" && "$SERVER_DATA_DIR" == "$HOME/.vscode2themoon-server" ]]; then
    root="$HOME/.vscodium-server/bin/$DISTRO_COMMIT"
  fi
  [[ -x "$root/bin/$SERVER_APP_NAME" ]] || return 1
  running_server "$root/bin/$SERVER_APP_NAME" || return 1
  [[ "$(SERVER_DIR="$root" get_installed_commit)" == "$DISTRO_COMMIT" ]] || return 1
  endpoint="$(sed -n 's/^Extension host agent listening on //p' "$SERVER_LOGFILE" | tail -n 1)"
  token="$(cat "$SERVER_TOKENFILE")"
  [[ -n "$token" && ( "$endpoint" =~ ^[0-9]+$ || -S "$endpoint" ) ]] || return 1
  LISTENING_ON="$endpoint"
  SERVER_CONNECTION_TOKEN="$token"
  echo "Reconnecting to running VSCodium Server"
  report_ready
}

INSTALL_LOCKED=no
LOCKED=no
try_reconnect
if command -v flock >/dev/null 2>&1; then
  # A fully installed build only needs the launch lock. An interrupted older
  # session may still hold .install.lock. Never remove another process's lock.
  if [[ ! -x "$SERVER_SCRIPT" || ! -x "$SERVER_DIR/node" ||
        ! -s "$SERVER_DIR/out/server-main.js" || -f "$SERVER_DIR/vscode-server.tar.gz" ||
        "$(get_installed_commit)" != "$DISTRO_COMMIT" ]]; then
    exec 8<>"$SERVER_DIR/.install.lock" || fail_and_exit 1
    until flock -n -x 8; do
      try_reconnect
      if (( SECONDS >= 120 )); then
        echo "Error: timed out waiting for VSCodium installation" >&2
        fail_and_exit 1
      fi
      sleep 1
    done
    INSTALL_LOCKED=yes
  fi
  exec 9<>"$SERVER_DIR/.launch.lock" || fail_and_exit 1
  until flock -n -x 9; do
    try_reconnect
    if (( SECONDS >= 150 )); then
      echo "Error: timed out waiting for VSCodium startup" >&2
      fail_and_exit 1
    fi
    sleep 1
  done
  LOCKED=yes
  trap release_lock EXIT
  trap 'exit 1' INT HUP TERM
  try_reconnect
fi
