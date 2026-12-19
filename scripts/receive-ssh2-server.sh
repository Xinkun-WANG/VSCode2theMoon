# ssh2 keeps fd 3 for the binary stream, separate from Bash's script on stdin.
# Run only when a compatible server is not already installed.
archive=vscode-server.tar.gz
partial="$archive.remote.part"
download_pid=
stop_download() {
  if [[ -n "$download_pid" ]]; then
    kill "$download_pid" 2>/dev/null || true
    wait "$download_pid" 2>/dev/null || true
    download_pid=
  fi
}

remote_download() {
  local start bytes previous threshold now
  threshold=$((MOON_THRESHOLD * 1024))
  previous=$(wc -c 2>/dev/null < "$partial" || echo 0)
  start=$SECONDS
  echo "%%SCRIPT_ID%%: ssh2-progress:$previous"
  if command -v wget >/dev/null 2>&1; then
    wget --tries=3 --timeout=10 --continue --no-verbose -O "$partial" "$SERVER_DOWNLOAD_URL" 3<&- 8>&- 9>&- &
  elif command -v curl >/dev/null 2>&1; then
    curl -fLsS --retry 2 --connect-timeout 10 -C - -o "$partial" "$SERVER_DOWNLOAD_URL" 3<&- 8>&- 9>&- &
  elif command -v fetch >/dev/null 2>&1; then
    fetch -r --timeout=10 -o "$partial" "$SERVER_DOWNLOAD_URL" 3<&- 8>&- 9>&- &
  else
    return 1
  fi
  download_pid=$!
  trap 'stop_download; exit 1' INT TERM HUP
  while kill -0 "$download_pid" 2>/dev/null; do
    sleep 1
    now=$SECONDS
    bytes=$(wc -c 2>/dev/null < "$partial" || echo 0)
    echo "%%SCRIPT_ID%%: ssh2-progress:$bytes"
    if (( now - start >= 10 )); then
      if (( threshold > 0 && bytes - previous < threshold * (now - start) )) && kill -0 "$download_pid" 2>/dev/null; then
        echo "Remote download below $MOON_THRESHOLD KiB/s; switching to client"
        stop_download
        return 1
      fi
      previous=$bytes
      start=$now
    fi
  done
  wait "$download_pid"
  local status=$?
  download_pid=
  if (( status != 0 )); then
    # A server that refuses range requests should get a fresh start next time.
    if (( status == 33 )); then rm -f "$partial"; fi
    return 1
  fi
  if [[ -n "$MOON_DIGEST" && "$MOON_PLATFORM" == "$PLATFORM" ]] && command -v sha256sum >/dev/null; then
    if ! echo "$MOON_DIGEST  $partial" | sha256sum -c - >/dev/null; then
      rm -f "$partial"
      return 1
    fi
  fi
  if ! tar -tzf "$partial" >/dev/null 2>&1; then
    rm -f "$partial"
    return 1
  fi
  mv -f "$partial" "$archive"
}

if [[ "$LOCAL_SERVER_DOWNLOAD" == always || "$MOON_CACHED" == "$PLATFORM" ]] || ! remote_download; then
  echo "%%SCRIPT_ID%%: ssh2-download:$PLATFORM"
  upload="$archive.%%SCRIPT_ID%%.part"
  if ! cat <&3 > "$upload" || ! tar -tzf "$upload" >/dev/null 2>&1 || ! mv -f "$upload" "$archive"; then
    rm -f "$upload"
    echo "Error: incomplete local server transfer" >&2
    fail_and_exit 1
  fi
  rm -f "$partial"
fi
