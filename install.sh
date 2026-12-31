#!/usr/bin/env bash
# eufyMake CraftKit — Hardened macOS Bootstrap Installer (Experimental / Untested on Real Mac)
# Recommended usage (download, inspect, pin release tag/commit, verify SHA-256, then run):
#   curl -fsSL https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.sh -o install.sh
#   less install.sh
#   CRAFTKIT_REPO="wukong0916/eufyMake-CraftKit" CRAFTKIT_REF="v1.0.0" CRAFTKIT_ZIP_SHA256="<SHA256>" bash install.sh
set -euo pipefail

REPO="${CRAFTKIT_REPO:-wukong0916/eufyMake-CraftKit}"
REF="${CRAFTKIT_REF:-${CRAFTKIT_BRANCH:-main}}"
INSTALL_DIR="${CRAFTKIT_DIR:-$HOME/eufyMake-CraftKit}"
EXPECTED_ZIP_SHA256="${CRAFTKIT_ZIP_SHA256:-}"
NO_LAUNCH="${CRAFTKIT_NO_LAUNCH:-0}"

# Keep placeholder detection separate from default string so bulk replacements cannot disarm guard
PLACEHOLDER_PREFIX="<O""WNER>/"
if [[ -z "$REPO" || "$REPO" == "${PLACEHOLDER_PREFIX}"* ]]; then
  echo "[CraftKit] ERROR: Set CRAFTKIT_REPO=\"owner/eufyMake-CraftKit\" before running." >&2
  exit 1
fi
if [[ ! "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "[CraftKit] ERROR: Invalid repository slug: $REPO" >&2
  exit 1
fi
if [[ -z "$REF" || "$REF" == -* || "$REF" == *".."* || ! "$REF" =~ ^[A-Za-z0-9._/-]{1,128}$ ]]; then
  echo "[CraftKit] ERROR: Invalid git ref/tag/branch: $REF" >&2
  exit 1
fi
if [[ -n "$EXPECTED_ZIP_SHA256" && ! "$EXPECTED_ZIP_SHA256" =~ ^[A-Fa-f0-9]{64}$ ]]; then
  echo "[CraftKit] ERROR: CRAFTKIT_ZIP_SHA256 must be 64 hex chars." >&2
  exit 1
fi

check_no_symlink_ancestors() {
  local p="$1"
  while [[ -n "$p" && "$p" != "/" ]]; do
    if [[ -L "$p" ]]; then
      echo "[CraftKit] ERROR: Refusing symlink in path: $p" >&2
      exit 1
    fi
    local next
    next="$(dirname "$p")"
    [[ "$next" == "$p" ]] && break
    p="$next"
  done
}

check_no_symlink_ancestors "$INSTALL_DIR"
echo "[CraftKit] Target directory: $INSTALL_DIR (repo=$REPO ref=$REF)"

EXPECTED_URL="https://github.com/$REPO.git"
GIT_WORKS=0
if command -v git >/dev/null 2>&1 && git --version >/dev/null 2>&1; then
  GIT_WORKS=1
fi

TMP_STAGE=""
cleanup_stage() {
  if [[ -n "$TMP_STAGE" && -e "$TMP_STAGE" ]]; then
    rm -rf -- "$TMP_STAGE"
    TMP_STAGE=""
  fi
}
trap cleanup_stage EXIT

if [[ -e "$INSTALL_DIR" || -L "$INSTALL_DIR" ]]; then
  if [[ -L "$INSTALL_DIR" || ! -d "$INSTALL_DIR" ]]; then
    echo "[CraftKit] ERROR: Refusing existing symlink or non-directory destination: $INSTALL_DIR" >&2
    exit 1
  fi
  if [[ "$GIT_WORKS" != "1" || ! -d "$INSTALL_DIR/.git" ]]; then
    echo "[CraftKit] ERROR: Destination already exists and is not a verified git checkout: $INSTALL_DIR" >&2
    echo "[CraftKit] Remove it or pass a fresh CRAFTKIT_DIR." >&2
    exit 1
  fi
  REMOTE_URL="$(git -C "$INSTALL_DIR" remote get-url origin 2>/dev/null || true)"
  NORM_REMOTE="$(printf '%s' "$REMOTE_URL" | sed 's/\.git$//' | tr '[:upper:]' '[:lower:]')"
  NORM_EXPECTED="$(printf '%s' "$EXPECTED_URL" | sed 's/\.git$//' | tr '[:upper:]' '[:lower:]')"
  if [[ "$NORM_REMOTE" != "$NORM_EXPECTED" ]]; then
    echo "[CraftKit] ERROR: Existing git origin mismatch ($REMOTE_URL != $EXPECTED_URL)." >&2
    exit 1
  fi
  if [[ -n "$(git -C "$INSTALL_DIR" status --porcelain 2>/dev/null)" ]]; then
    echo "[CraftKit] ERROR: Existing git checkout is dirty ($INSTALL_DIR). Refusing to overwrite or launch." >&2
    exit 1
  fi
  CUR_BRANCH="$(git -C "$INSTALL_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  if [[ "$CUR_BRANCH" != "$REF" ]]; then
    echo "[CraftKit] ERROR: Existing git checkout is on '$CUR_BRANCH' (expected '$REF')." >&2
    exit 1
  fi
  echo "[CraftKit] Verified clean matching git clone — pulling fast-forward updates..."
  git -C "$INSTALL_DIR" pull --ff-only origin "$REF"
elif [[ "$GIT_WORKS" == "1" && -z "$EXPECTED_ZIP_SHA256" ]]; then
  PARENT_DIR="$(dirname "$INSTALL_DIR")"
  mkdir -p -- "$PARENT_DIR"
  TMP_STAGE="$(mktemp -d "$PARENT_DIR/.craftkit-stage.XXXXXX")"
  rm -rf -- "$TMP_STAGE"
  echo "[CraftKit] Cloning $EXPECTED_URL (ref: $REF)..."
  git clone --depth 1 --branch "$REF" -- "$EXPECTED_URL" "$TMP_STAGE"
  if [[ ! -f "$TMP_STAGE/desktop/start-studio-mac.sh" || -L "$TMP_STAGE/desktop/start-studio-mac.sh" ]]; then
    echo "[CraftKit] ERROR: Cloned repo missing regular macOS launcher." >&2
    exit 1
  fi
  mv -- "$TMP_STAGE" "$INSTALL_DIR"
  TMP_STAGE=""
else
  if [[ "$REF" =~ ^[0-9a-f]{40}$ ]]; then
    ZIP_URL="https://github.com/$REPO/archive/$REF.zip"
  elif [[ "$REF" =~ ^v?[0-9]+\.[0-9]+ ]]; then
    ZIP_URL="https://github.com/$REPO/archive/refs/tags/$REF.zip"
  else
    ZIP_URL="https://github.com/$REPO/archive/refs/heads/$REF.zip"
  fi
  PARENT_DIR="$(dirname "$INSTALL_DIR")"
  mkdir -p -- "$PARENT_DIR"
  TMP_STAGE="$(mktemp -d "$PARENT_DIR/.craftkit-stage.XXXXXX")"
  ZIP_FILE="$TMP_STAGE/craftkit.zip"
  echo "[CraftKit] Downloading archive: $ZIP_URL ..."
  curl -fsSL -- "$ZIP_URL" -o "$ZIP_FILE"

  if [[ -n "$EXPECTED_ZIP_SHA256" ]]; then
    if command -v shasum >/dev/null 2>&1; then
      GOT_HASH="$(shasum -a 256 -- "$ZIP_FILE" | awk '{print $1}')"
    elif command -v sha256sum >/dev/null 2>&1; then
      GOT_HASH="$(sha256sum -- "$ZIP_FILE" | awk '{print $1}')"
    else
      echo "[CraftKit] ERROR: No SHA-256 tool available to verify archive." >&2
      exit 1
    fi
    if [[ "$(printf '%s' "$GOT_HASH" | tr '[:upper:]' '[:lower:]')" != "$(printf '%s' "$EXPECTED_ZIP_SHA256" | tr '[:upper:]' '[:lower:]')" ]]; then
      echo "[CraftKit] ERROR: Archive SHA-256 mismatch (expected $EXPECTED_ZIP_SHA256, got $GOT_HASH)." >&2
      exit 1
    fi
    echo "[CraftKit] Verified archive SHA-256: $GOT_HASH"
  fi

  # A6: Defensive archive validation via python3 zipfile (anti-zip-slip, no symlinks, no duplicates, size/entry caps, single root)
  if ! command -v python3 >/dev/null 2>&1; then
    echo "[CraftKit] ERROR: python3 is required for safe ZIP validation when git is unavailable." >&2
    exit 1
  fi
  OUT_DIR="$TMP_STAGE/out"
  mkdir -p -- "$OUT_DIR"
  python3 - "$ZIP_FILE" "$OUT_DIR" <<'PY'
import os, sys, zipfile
zip_path, out_dir = sys.argv[1], os.path.realpath(sys.argv[2])
MAX_ENTRIES, MAX_BYTES = 2000, 120 * 1024 * 1024
with zipfile.ZipFile(zip_path, 'r') as zf:
    infos = zf.infolist()
    if len(infos) > MAX_ENTRIES:
        raise SystemExit(f"Archive entry count exceeds limit: {len(infos)}")
    seen, roots, total = set(), set(), 0
    for info in infos:
        name = info.filename
        if not name:
            continue
        unix_mode = (info.external_attr >> 16) & 0o170000
        if unix_mode == 0o120000:
            raise SystemExit(f"Archive symlink entry rejected: {name}")
        norm = name.replace('\\', '/')
        if norm.startswith('/') or '..' in norm.split('/') or ':' in norm.split('/')[0]:
            raise SystemExit(f"Archive traversal rejected: {name}")
        trimmed = norm.rstrip('/')
        if trimmed:
            key = trimmed.lower()
            if key in seen:
                raise SystemExit(f"Duplicate normalized entry rejected: {name}")
            seen.add(key)
            roots.add(trimmed.split('/')[0])
        total += info.file_size
        if total > MAX_BYTES:
            raise SystemExit(f"Archive expanded size exceeds limit: {total}")
        dest = os.path.realpath(os.path.join(out_dir, *norm.split('/')))
        if not (dest == out_dir or dest.startswith(out_dir + os.sep)):
            raise SystemExit(f"Archive escape rejected: {name}")
        if norm.endswith('/'):
            os.makedirs(dest, exist_ok=True)
        else:
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with zf.open(info, 'r') as src, open(dest, 'wb') as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    dst.write(chunk)
    if len(roots) != 1:
        raise SystemExit(f"Archive must contain exactly 1 root folder (found {len(roots)})")
PY
  ROOT_COUNT=0
  EXTRACTED=""
  for d in "$OUT_DIR"/*; do
    if [[ -d "$d" && ! -L "$d" ]]; then
      ROOT_COUNT=$((ROOT_COUNT + 1))
      EXTRACTED="$d"
    fi
  done
  if [[ "$ROOT_COUNT" != "1" || -z "$EXTRACTED" ]]; then
    echo "[CraftKit] ERROR: Expected exactly 1 extracted root directory (found $ROOT_COUNT)." >&2
    exit 1
  fi
  if [[ ! -f "$EXTRACTED/desktop/start-studio-mac.sh" || -L "$EXTRACTED/desktop/start-studio-mac.sh" ]]; then
    echo "[CraftKit] ERROR: Extracted archive missing regular macOS launcher." >&2
    exit 1
  fi
  mv -- "$EXTRACTED" "$INSTALL_DIR"
  cleanup_stage
fi

LAUNCHER="$INSTALL_DIR/desktop/start-studio-mac.sh"
if [[ ! -f "$LAUNCHER" || -L "$LAUNCHER" ]]; then
  echo "[CraftKit] ERROR: Regular launcher not found: $LAUNCHER" >&2
  exit 1
fi
chmod +x -- "$LAUNCHER" "$INSTALL_DIR/desktop/Start-CraftKit-Mac.command"
echo "[CraftKit] Installed & verified -> $INSTALL_DIR"
echo "[CraftKit] NOTE: macOS desktop support is experimental (not yet physically tested on a real Mac)."

# A7: Explicitly clean any temporary staging directory BEFORE exec (exec bypasses shell EXIT trap)
cleanup_stage

if [[ "$NO_LAUNCH" != "1" ]]; then
  exec "$LAUNCHER"
fi
