#!/bin/sh
# Launch the unpacked Guild Doctor build.
# The AppImage uses its own runtime. This script is for the .tar.gz.
# It asks Chromium for Wayland or X11, and skips the setuid sandbox only
# when user namespaces are unavailable. That is the case where Electron
# would abort before the window opens.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
bin="$here/guild-doctor"
if [ ! -x "$bin" ]; then
  echo "Guild Doctor binary is missing next to launch.sh" >&2
  exit 1
fi
export ELECTRON_OZONE_PLATFORM_HINT="${ELECTRON_OZONE_PLATFORM_HINT:-auto}"
if command -v unshare >/dev/null 2>&1 && unshare --user --map-root-user true >/dev/null 2>&1; then
  exec "$bin" --ozone-platform-hint=auto "$@"
fi
exec "$bin" --no-sandbox --disable-setuid-sandbox --ozone-platform-hint=auto "$@"
