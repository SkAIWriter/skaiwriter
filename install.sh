#!/bin/bash
# Install SkAIWriter on a Mac, and start it. Paste into Terminal:
#
#   curl -fsSL https://raw.githubusercontent.com/SkAIWriter/skaiwriter/main/install.sh | bash
#
# Nothing needs installing first and no admin password is asked for: it brings its own copy of
# Node.js and fetches the code without git. Everything goes in ~/SkAIWriter (your projects go in
# ~/SkAIWriter/projects). Run it again to update; your keys (.env) are kept.
set -euo pipefail

HOME_DIR="${SKAIWRITER_HOME:-$HOME/SkAIWriter}"
APP="$HOME_DIR/app"
NODE_DIR="$HOME_DIR/node"
SOURCE="https://github.com/SkAIWriter/skaiwriter/archive/refs/heads/main.tar.gz"
LAUNCHER="${SKAIWRITER_LAUNCHER:-$HOME/Desktop/SkAIWriter.command}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*"; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "SkAIWriter's installer is for macOS."
mkdir -p "$HOME_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Node.js 24 or newer: the one already here, or a private copy in ~/SkAIWriter/node.
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]; }
if [ -x "$NODE_DIR/bin/node" ]; then
  export PATH="$NODE_DIR/bin:$PATH"
elif ! node_ok || [ -n "${SKAIWRITER_OWN_NODE:-}" ]; then
  say "Getting Node.js (about 50 MB)…"
  case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) fail "Unknown processor: $(uname -m)" ;; esac
  BASE="https://nodejs.org/dist/latest-v24.x"
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt" || fail "Could not reach nodejs.org. Check your internet connection and try again."
  FILE="$(grep -o "node-v24[0-9.]*-darwin-$ARCH\.tar\.gz" "$WORK/SHASUMS256.txt" | head -1)"
  [ -n "$FILE" ] || fail "Could not find Node.js 24 for this Mac on nodejs.org."
  curl -fsSL "$BASE/$FILE" -o "$WORK/$FILE"
  (cd "$WORK" && grep " $FILE\$" SHASUMS256.txt | shasum -a 256 -c - >/dev/null) || fail "The Node.js download did not match its checksum. Try again."
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xzf "$WORK/$FILE" -C "$NODE_DIR" --strip-components 1
  export PATH="$NODE_DIR/bin:$PATH"
fi

# 2. The code, without git. An update keeps the keys.
say "Getting SkAIWriter…"
curl -fsSL "${SKAIWRITER_SOURCE:-$SOURCE}" -o "$WORK/app.tar.gz" || fail "Could not reach GitHub. Check your internet connection and try again."
mkdir -p "$WORK/app" && tar -xzf "$WORK/app.tar.gz" -C "$WORK/app" --strip-components 1
[ -f "$APP/.env" ] && cp -p "$APP/.env" "$WORK/app/.env"
[ -d "$APP/node_modules" ] && mv "$APP/node_modules" "$WORK/app/node_modules"
rm -rf "$APP" && mv "$WORK/app" "$APP"

# 3. Its packages. Quiet: the full log is kept in case it fails.
say "Installing (the first time takes a few minutes)…"
(cd "$APP" && npm install --no-audit --no-fund --loglevel=error >"$HOME_DIR/install.log" 2>&1) || fail "The install failed. The details are in $HOME_DIR/install.log"

# 4. An icon to start it next time.
cat >"$LAUNCHER" <<EOF
#!/bin/bash
# Starts SkAIWriter and opens it in your browser. Closing this window stops it.
export PATH="$NODE_DIR/bin:\$PATH"
cd "$APP" && npm start --silent
EOF
chmod +x "$LAUNCHER"

say "Installed. Next time, double-click SkAIWriter on your Desktop to start it."
[ -n "${SKAIWRITER_NO_START:-}" ] && exit 0
cd "$APP" && exec npm start --silent
