# Inserted into open-remote-ssh's Bash installer after checking the app's own install.
# Only borrow the executable. Keep the lock, token, logs and PID in our own directory.
SHARED_CODIUM="$HOME/.vscodium-server/bin/$DISTRO_COMMIT"
if [[ "$SERVER_DATA_DIR" == "$HOME/.vscode2themoon-server" &&
      "$SERVER_APP_NAME" == codium-server && ! -f "$SERVER_SCRIPT" &&
      "$MODIFY_PRODUCT_JSON" == false && -z "$SERVER_VALIDATION_FLAG" &&
      -x "$SHARED_CODIUM/bin/codium-server" && -x "$SHARED_CODIUM/node" &&
      -s "$SHARED_CODIUM/out/server-main.js" && -s "$SHARED_CODIUM/product.json" &&
      "$(SERVER_DIR="$SHARED_CODIUM" get_installed_commit)" == "$DISTRO_COMMIT" ]]; then
  # Check that the bundled Node actually runs here, including its libc dependencies.
  if "$SHARED_CODIUM/node" -e '
    const p = require(process.argv[1]);
    const arch = process.arch === "arm" ? "armhf" : process.arch;
    if (p.serverApplicationName !== "codium-server" || p.commit !== process.argv[2] ||
        arch !== process.argv[3]) process.exit(1);
  ' "$SHARED_CODIUM/product.json" "$DISTRO_COMMIT" "$SERVER_ARCH" 2>/dev/null; then
    SERVER_SCRIPT="$SHARED_CODIUM/bin/codium-server"
    echo "Reusing VSCodium Server build $DISTRO_COMMIT"
  fi
fi
