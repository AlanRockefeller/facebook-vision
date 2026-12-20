#!/usr/bin/env bash
# Register the Codex helper with Firefox (native messaging). Run once, and again
# if you move this folder or reinstall Codex.
set -euo pipefail

NAME=fbvision_codex
EXT_ID="facebook-vision@alanrockefeller"
# Chromium id, fixed by the key in scripts/build-chromium.js.
CHROME_ID="nfnplojbhjkbjbpppacehfoilaofoald"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOST="$HERE/fbvision_host.py"

chmod +x "$HOST"

codex_path="$(command -v codex || true)"
if [[ -z $codex_path ]]; then
  echo "warning: codex isn't on PATH; the helper will look in the usual places" >&2
fi
python3 -c 'import json,sys; json.dump({"codex": sys.argv[1]}, open(sys.argv[2], "w"))' \
  "$codex_path" "$HERE/host-config.json"

manifest=$(python3 -c 'import json,sys; print(json.dumps({
  "name": sys.argv[1],
  "description": "Facebook Vision: runs the local Codex CLI",
  "path": sys.argv[2],
  "type": "stdio",
  "allowed_extensions": [sys.argv[3]],
}, indent=2))' "$NAME" "$HOST" "$EXT_ID")

# Firefox reads ~/.mozilla/native-messaging-hosts; newer builds with XDG profiles
# may read ~/.config/mozilla/native-messaging-hosts. Write both.
for dir in "$HOME/.mozilla/native-messaging-hosts" "${XDG_CONFIG_HOME:-$HOME/.config}/mozilla/native-messaging-hosts"; do
  mkdir -p "$dir"
  printf '%s\n' "$manifest" > "$dir/$NAME.json"
  echo "wrote $dir/$NAME.json"
done

# Chromium-family browsers want allowed_origins instead of allowed_extensions.
chrome_manifest=$(python3 -c 'import json,sys; print(json.dumps({
  "name": sys.argv[1],
  "description": "Facebook Vision: runs the local Codex CLI",
  "path": sys.argv[2],
  "type": "stdio",
  "allowed_origins": ["chrome-extension://%s/" % sys.argv[3]],
}, indent=2))' "$NAME" "$HOST" "$CHROME_ID")

config="${XDG_CONFIG_HOME:-$HOME/.config}"
for browser_dir in chromium google-chrome google-chrome-beta BraveSoftware/Brave-Browser microsoft-edge vivaldi; do
  # Chromium always; the others only if installed (their profile folder exists).
  [[ $browser_dir == chromium || -d $config/$browser_dir ]] || continue
  dir="$config/$browser_dir/NativeMessagingHosts"
  mkdir -p "$dir"
  printf '%s\n' "$chrome_manifest" > "$dir/$NAME.json"
  echo "wrote $dir/$NAME.json"
done
echo "codex: ${codex_path:-(not found)}"
