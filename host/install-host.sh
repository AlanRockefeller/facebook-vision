#!/usr/bin/env bash
# Register the Codex helper with Firefox and Chromium-family browsers (native
# messaging). Run once, and again if you move this folder or reinstall Codex.
#   --firefox-only  register for Firefox and remove any Chromium registrations
#   --uninstall     remove every registration this script writes
#   --local-vision DIR   let the helper start the copy of Vision in DIR (serve_local.py and
#                        its .venv) when it's needed; "none" turns that off. Changes nothing else.
set -euo pipefail

mode=all
case "${1:-}" in
  "") ;;
  --firefox-only) mode=firefox ;;
  --uninstall) mode=none ;;
  --local-vision) mode=vision ;;
  *) echo "usage: $0 [--firefox-only | --uninstall | --local-vision DIR|none]" >&2; exit 2 ;;
esac

NAME=fbvision_codex
EXT_ID="facebook-vision@alanrockefeller"
# Chromium id, fixed by the key in scripts/build-chromium.js.
CHROME_ID="nfnplojbhjkbjbpppacehfoilaofoald"
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOST="$HERE/fbvision_host.py"
config="${XDG_CONFIG_HOME:-$HOME/.config}"
FIREFOX_DIRS=("$HOME/.mozilla/native-messaging-hosts" "$config/mozilla/native-messaging-hosts")
CHROME_BROWSERS=(chromium google-chrome google-chrome-beta BraveSoftware/Brave-Browser microsoft-edge vivaldi)

remove() { # remove "$1/$NAME.json" if it's there
  if [[ -f $1/$NAME.json ]]; then
    rm -f -- "$1/$NAME.json"
    echo "removed $1/$NAME.json"
  fi
}

set_config() { # set_config KEY VALUE, keeping the rest; an empty VALUE removes KEY
  python3 -c 'import json, sys
key, value, path = sys.argv[1:]
try:
    config = json.load(open(path))
except (OSError, ValueError):
    config = {}
config.pop(key, None)
if value or key == "codex":
    config[key] = value
json.dump(config, open(path, "w"))' "$1" "$2" "$HERE/host-config.json"
}

if [[ $mode == vision ]]; then
  dir="${2:-}"
  if [[ $dir == none ]]; then
    set_config local_vision ""
    echo "The helper no longer starts a Vision on this computer."
    exit 0
  fi
  if [[ -z $dir || ! -f $dir/serve_local.py || ! -x $dir/.venv/bin/python ]]; then
    echo "$0: '$dir' has no serve_local.py with a .venv" >&2
    exit 1
  fi
  dir="$(cd -- "$dir" && pwd)"
  set_config local_vision "$dir"
  echo "The helper starts the Vision in $dir when it's needed."
  exit 0
fi

if [[ $mode == none ]]; then
  for dir in "${FIREFOX_DIRS[@]}"; do remove "$dir"; done
  for b in "${CHROME_BROWSERS[@]}"; do remove "$config/$b/NativeMessagingHosts"; done
  rm -f -- "$HERE/host-config.json"
  echo "Codex helper unregistered from all browsers."
  exit 0
fi

chmod +x "$HOST"

codex_path="$(command -v codex || true)"
if [[ -z $codex_path ]]; then
  echo "warning: codex isn't on PATH; the helper will look in the usual places" >&2
fi
set_config codex "$codex_path"

manifest=$(python3 -c 'import json,sys; print(json.dumps({
  "name": sys.argv[1],
  "description": "Facebook Vision: runs the local Codex CLI",
  "path": sys.argv[2],
  "type": "stdio",
  "allowed_extensions": [sys.argv[3]],
}, indent=2))' "$NAME" "$HOST" "$EXT_ID")

# Firefox reads ~/.mozilla/native-messaging-hosts; newer builds with XDG profiles
# may read ~/.config/mozilla/native-messaging-hosts. Write both.
for dir in "${FIREFOX_DIRS[@]}"; do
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

for browser_dir in "${CHROME_BROWSERS[@]}"; do
  if [[ $mode == firefox ]]; then
    remove "$config/$browser_dir/NativeMessagingHosts"
    continue
  fi
  # Chromium always; the others only if installed (their profile folder exists).
  [[ $browser_dir == chromium || -d $config/$browser_dir ]] || continue
  dir="$config/$browser_dir/NativeMessagingHosts"
  mkdir -p "$dir"
  printf '%s\n' "$chrome_manifest" > "$dir/$NAME.json"
  echo "wrote $dir/$NAME.json"
done
echo "codex: ${codex_path:-(not found)}"
