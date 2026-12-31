#!/usr/bin/env bash
# Launch eufyMake / Anker Make Studio on macOS (Apple Silicon & Intel Universal)
# with CraftKit plugins auto-attached via loopback CEF CDP (no Studio binary edits!).
#
# Zero-Brew / Zero-Admin Portable Node.js 22 Bootstrap (inspired by tj/n & nvm):
#   1. Scans existing Node 22+ across PATH, Homebrew (/opt/homebrew, /usr/local),
#      nvm, fnm, volta, mise, asdf, tj/n, and local desktop/.node/bin/node.
#   2. If missing or < v22, automatically downloads the official OpenJS-notarized
#      Node.js 22 darwin-arm64 (including Rosetta 2 detection) or darwin-x64 tarball
#      from 3 mirrors (npmmirror -> TUNA -> nodejs.org), verifies SHA-256, extracts
#      only bin/node into desktop/.node/bin/node (~90MB, zero sudo, Gatekeeper-safe).
#   3. Launches Studio with loopback CDP port 9230 and spawns em_inject.mjs as a
#      silent background daemon (--auto-exit --log-file) that auto-exits 15s after
#      Studio closes. Pass --foreground to stay attached in the terminal.
#
# Bash 3.2+ compatible (macOS built-in /bin/bash safe: no associative arrays / GNU flags).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd -P)"
CDP_PORT="${CRAFTKIT_CDP_PORT:-9230}"
SPRITE_PORT="${CRAFTKIT_ASSET_PORT:-17821}"
STUDIO_BIN="${EM_STUDIO_EXE:-}"
APP_PATH="${EM_STUDIO_APP:-}"
SAVED_APP_FILE="$ROOT/.studio-path-mac.txt"
PID_FILE="$ROOT/.craftkit.pid"
FOREGROUND=0

for arg in "$@"; do
  case "$arg" in
    --foreground|-f) FOREGROUND=1 ;;
    --port=*) CDP_PORT="${arg#--port=}" ;;
  esac
done

# ---------- 1. Node.js 22+ Discovery & Portable Bootstrap ----------

get_node_major() {
  local bin="$1"
  if [[ -z "$bin" || ! -x "$bin" ]]; then
    echo "0"
    return
  fi
  local raw
  raw="$("$bin" -v 2>/dev/null | head -n 1 || true)"
  if [[ "$raw" =~ ^v([0-9]+) ]]; then
    echo "${BASH_REMATCH[1]}"
  else
    echo "0"
  fi
}

verify_node_codesign() {
  local bin="$1"
  [[ -x "$bin" ]] || return 1
  if [[ "$(uname -s)" != "Darwin" ]]; then
    return 0
  fi
  if ! command -v codesign >/dev/null 2>&1; then
    return 1
  fi
  codesign --verify --strict "$bin" >/dev/null 2>&1 || return 1
  local info
  info="$(codesign -dv "$bin" 2>&1 || true)"
  if printf '%s\n' "$info" | grep -Eq 'Authority=Developer ID Application:.*(Node\.js Foundation|OpenJS Foundation)'; then
    return 0
  fi
  return 1
}

find_node_22() {
  local cand maj

  # 1. Local portable Node provisioned by CraftKit (R01: 复用缓存前强制复验 Apple Developer ID 签名)
  if [[ -x "$ROOT/.node/bin/node" ]]; then
    if verify_node_codesign "$ROOT/.node/bin/node"; then
      maj="$(get_node_major "$ROOT/.node/bin/node")"
      if [[ "$maj" -ge 22 ]]; then
        echo "$ROOT/.node/bin/node"
        return 0
      fi
    else
      echo "[CraftKit] 警告：本地缓存 .node/bin/node 代码签名校验未通过，将忽略并重新获取官方签名版本。" >&2
    fi
  fi

  # 2. Current PATH + common macOS package managers (Finder .command often omits Homebrew/nvm!)
  local fixed_cands=(
    "$(command -v node 2>/dev/null || true)"
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
    "$HOME/.volta/bin/node"
    "$HOME/.asdf/shims/node"
    "$HOME/.local/bin/node"
  )
  for cand in "${fixed_cands[@]}"; do
    if [[ -n "$cand" && -x "$cand" ]]; then
      maj="$(get_node_major "$cand")"
      if [[ "$maj" -ge 22 ]]; then
        echo "$cand"
        return 0
      fi
    fi
  done

  # 3. Version manager directories (nvm / fnm / mise / tj-n) - pick highest major >= 22
  local best_bin=""
  local best_maj=0
  local glob_roots=(
    "$HOME/.nvm/versions/node"
    "$HOME/Library/Application Support/fnm/node-versions"
    "$HOME/.fnm/node-versions"
    "$HOME/.local/share/mise/installs/node"
    "$HOME/.local/share/rtx/installs/node"
    "/usr/local/n/versions/node"
  )
  local gdir sub
  for gdir in "${glob_roots[@]}"; do
    [[ -d "$gdir" ]] || continue
    for sub in "$gdir"/*; do
      [[ -d "$sub" ]] || continue
      for cand in "$sub/bin/node" "$sub/installation/bin/node"; do
        if [[ -x "$cand" ]]; then
          maj="$(get_node_major "$cand")"
          if [[ "$maj" -ge 22 && "$maj" -gt "$best_maj" ]]; then
            best_maj="$maj"
            best_bin="$cand"
          fi
        fi
      done
    done
  done

  if [[ -n "$best_bin" ]]; then
    echo "$best_bin"
    return 0
  fi
  return 1
}

detect_node_arch() {
  local m
  m="$(uname -m)"
  if [[ "$m" == "arm64" || "$m" == "aarch64" ]]; then
    echo "arm64"
    return
  fi
  # Apple Silicon running under Rosetta 2 x86_64 terminal -> still fetch native arm64 Node!
  if [[ "$m" == "x86_64" ]]; then
    local translated
    translated="$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)"
    if [[ "$translated" == "1" ]]; then
      echo "arm64"
      return
    fi
  fi
  echo "x64"
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual=""
  if [[ ! "$expected" =~ ^[0-9a-fA-F]{64}$ ]]; then
    return 1
  fi
  if command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  elif command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v openssl >/dev/null 2>&1; then
    actual="$(openssl dgst -sha256 "$file" | awk '{print $NF}')"
  else
    # F09: 缺少任何 SHA-256 校验工具时故障闭合拒绝执行，绝不跳过校验放行
    echo "           [安全校验] 系统缺少 shasum/sha256sum/openssl，无法验证下载完整性，已中止。" >&2
    return 1
  fi
  [[ "$(printf '%s' "$actual" | tr '[:upper:]' '[:lower:]')" == "$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')" ]]
}

parse_shasums_line() {
  # Usage: parse_shasums_line <arch>  (reads SHASUMS256.txt from stdin)
  # Prints: "<sha256> <tarball_filename>"
  local arch="$1"
  awk -v suf="-darwin-${arch}.tar.gz" '
    NF >= 2 {
      fn = $2
      if (substr(fn, length(fn) - length(suf) + 1) == suf) {
        print $1, fn
        exit
      }
    }
  '
}

download_portable_node() {
  local arch
  arch="$(detect_node_arch)"
  local node_dir="$ROOT/.node"
  local target_bin="$node_dir/bin/node"
  local tmp_dir
  tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/craftkit-node.XXXXXX")"
  # Bash 3.2 safe cleanup (avoid RETURN trap + local variable unbound under set -u)
  local dl_result=""

  local mirror_names=(
    "阿里云国内镜像"
    "清华校园镜像"
    "Node.js 官方源"
  )
  local mirror_bases=(
    "https://npmmirror.com/mirrors/node/latest-v22.x"
    "https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/latest-v22.x"
    "https://nodejs.org/dist/latest-v22.x"
  )

  local i
  for i in 0 1 2; do
    local name="${mirror_names[$i]}"
    local base="${mirror_bases[$i]}"
    echo "[CraftKit] 正在自动准备 macOS (${arch}) Node.js 22 独立运行环境（${name}，免安装、免 Homebrew、仅首次需要）..." >&2

    local sums_file="$tmp_dir/SHASUMS256.txt"
    if ! curl -fsSL --connect-timeout 12 --max-time 25 "${base}/SHASUMS256.txt" -o "$sums_file" 2>/dev/null; then
      echo "           ${name} 连接超时或失败，自动切换下一个源..." >&2
      continue
    fi

    local entry expected_sha tarball
    entry="$(parse_shasums_line "$arch" < "$sums_file" || true)"
    expected_sha="$(printf '%s' "$entry" | awk '{print $1}')"
    tarball="$(printf '%s' "$entry" | awk '{print $2}')"
    if [[ -z "$expected_sha" || -z "$tarball" || ! "$expected_sha" =~ ^[0-9a-fA-F]{64}$ || ! "$tarball" =~ ^node-v22\.[0-9]+\.[0-9]+-darwin-(arm64|x64)\.tar\.gz$ ]]; then
      echo "           ${name} 未匹配到合法的 darwin-${arch} Node 22 安装包，切换下一个源..." >&2
      continue
    fi

    local tgz_path="$tmp_dir/$tarball"
    echo "           下载 ${tarball}..." >&2
    if ! curl -fSL --progress-bar --connect-timeout 15 --max-time 300 "${base}/${tarball}" -o "$tgz_path"; then
      echo "           ${name} 下载中断，自动切换下一个源..." >&2
      rm -f "$tgz_path"
      continue
    fi

    echo "           校验 SHA-256 完整性..." >&2
    if ! verify_sha256 "$tgz_path" "$expected_sha"; then
      echo "           SHA-256 校验未通过，自动切换下一个源..." >&2
      rm -f "$tgz_path"
      continue
    fi

    local folder_name="${tarball%.tar.gz}"
    local ext_dir="$tmp_dir/ext"
    mkdir -p "$ext_dir" "$node_dir/bin"
    echo "           解压官方签名 Node.js 二进制..." >&2
    # F09: 仅精准提取单个 bin/node，绝不回退全包解包；且不剥离 macOS quarantine 属性
    if ! tar -xzf "$tgz_path" -C "$ext_dir" "${folder_name}/bin/node" 2>/dev/null; then
      echo "           精准提取 bin/node 失败，切换下一个源..." >&2
      continue
    fi

    if [[ -f "$ext_dir/${folder_name}/bin/node" && ! -L "$ext_dir/${folder_name}/bin/node" ]]; then
      mv -f "$ext_dir/${folder_name}/bin/node" "${target_bin}.tmp"
      chmod +x "${target_bin}.tmp"
      echo "           校验 OpenJS / Node.js Foundation 官方代码签名..." >&2
      if ! verify_node_codesign "${target_bin}.tmp"; then
        echo "           [安全校验] node 二进制代码签名无效或发布者非 OpenJS/Node.js Foundation，已拒绝执行并切换源..." >&2
        rm -f "${target_bin}.tmp"
        continue
      fi
      mv -f "${target_bin}.tmp" "$target_bin"
      local chk_maj
      chk_maj="$(get_node_major "$target_bin")"
      if [[ "$chk_maj" -ge 22 ]]; then
        dl_result="$target_bin"
        break
      fi
    fi
    echo "           解压验证失败，切换下一个源..." >&2
  done

  rm -rf "$tmp_dir"
  if [[ -n "$dl_result" ]]; then
    echo "$dl_result"
    return 0
  fi
  return 1
}

# ---------- 2. Studio App Resolution Helpers ----------

resolve_app_executable() {
  local app="$1"
  [[ -d "$app" ]] || return 1
  local exec_name=""
  if [[ -x "/usr/libexec/PlistBuddy" && -f "$app/Contents/Info.plist" ]]; then
    exec_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist" 2>/dev/null || true)"
  fi
  local bin_cand
  for bin_cand in \
    "$app/Contents/MacOS/${exec_name:-eufyStudio}" \
    "$app/Contents/MacOS/eufyStudio" \
    "$app/Contents/MacOS/eufyMake Studio" \
    "$app/Contents/MacOS/Anker Make Studio"; do
    if [[ -x "$bin_cand" ]]; then
      echo "$bin_cand"
      return 0
    fi
  done
  return 1
}

find_studio_bin() {
  if [[ -n "$STUDIO_BIN" && -x "$STUDIO_BIN" ]]; then
    echo "$STUDIO_BIN"
    return 0
  fi

  if [[ -z "$APP_PATH" && -f "$SAVED_APP_FILE" ]]; then
    local saved
    saved="$(tr -d '\r\n' < "$SAVED_APP_FILE" 2>/dev/null || true)"
    if [[ -n "$saved" ]]; then
      if [[ -x "$saved" && ! -d "$saved" ]]; then
        echo "$saved"
        return 0
      elif [[ -d "$saved" ]]; then
        APP_PATH="$saved"
      fi
    fi
  fi

  if [[ -z "$APP_PATH" ]]; then
    local cand
    for cand in \
      "/Applications/Anker Make Studio.app" \
      "/Applications/eufyMake Studio.app" \
      "/Applications/eufyMake Studio CN.app" \
      "/Applications/Anker Make Studio CN.app" \
      "$HOME/Applications/Anker Make Studio.app" \
      "$HOME/Applications/eufyMake Studio.app"; do
      if [[ -d "$cand" ]]; then
        APP_PATH="$cand"
        break
      fi
    done
  fi

  if [[ -z "$APP_PATH" ]] && command -v mdfind >/dev/null 2>&1; then
    APP_PATH="$(mdfind 'kMDItemCFBundleIdentifier == "com.anker.pceufyMake" || kMDItemCFBundleIdentifier == "com.anker.pceufymake"' 2>/dev/null | head -n 1 || true)"
  fi

  if [[ -n "$APP_PATH" && -d "$APP_PATH" ]]; then
    resolve_app_executable "$APP_PATH" && return 0
  fi
  return 1
}

stop_existing_daemon() {
  if [[ -f "$PID_FILE" ]]; then
    local raw_pid old_pid my_uid proc_uid cmdline canon_inject
    raw_pid="$(head -n 1 "$PID_FILE" 2>/dev/null | tr -d '[:space:]' || true)"
    # P2-04: 严格验证正整数纯数字 PID（禁前导零八进制）、进程归属当前用户 UID 且命令行包含规范化绝对脚本路径
    if [[ "$raw_pid" =~ ^[1-9][0-9]{0,7}$ ]] && [[ "$raw_pid" -gt 1 ]]; then
      old_pid="$raw_pid"
      if kill -0 "$old_pid" 2>/dev/null; then
        my_uid="$(id -u)"
        proc_uid="$(ps -p "$old_pid" -o uid= 2>/dev/null | tr -d '[:space:]' || true)"
        cmdline="$(ps -p "$old_pid" -o args= 2>/dev/null || true)"
        canon_inject="$(cd "$ROOT/host" 2>/dev/null && pwd -P)/em_inject.mjs"
        if [[ "$proc_uid" == "$my_uid" && "$cmdline" == *node* && "$cmdline" == *"$canon_inject"* ]]; then
          kill "$old_pid" 2>/dev/null || true
          sleep 0.4
        fi
      fi
    fi
    rm -f "$PID_FILE"
  fi
}

# Allow sourcing this file for unit tests without running main!
if [[ "${CRAFTKIT_SOURCE_ONLY:-0}" == "1" ]]; then
  return 0 2>/dev/null || exit 0
fi

# ========== MAIN EXECUTION ==========

# 1. Ensure Node.js 22+ (auto-provision portable official binary if absent)
NODE_BIN="$(find_node_22 || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo ""
  NODE_BIN="$(download_portable_node || true)"
  if [[ -z "$NODE_BIN" ]]; then
    echo "[CraftKit] 3 个镜像源均无法连接（请检查网络/代理），正在打开 Node.js 官网..." >&2
    echo "           下载安装 macOS 版 Node.js 22 LTS (.pkg) 后，重新双击 Start-CraftKit-Mac.command 即可。" >&2
    open "https://nodejs.org/" 2>/dev/null || true
    exit 1
  fi
  echo "[CraftKit] ✓ Node.js $("$NODE_BIN" -v) 独立环境已自动配置完成！"
fi
NODE_VER="$("$NODE_BIN" -v 2>/dev/null || echo unknown)"

# 2. Locate Studio executable (with drag-and-drop fallback if custom install location)
STUDIO_BIN="$(find_studio_bin || true)"
if [[ -z "$STUDIO_BIN" ]]; then
  echo ""
  echo "[CraftKit] 未能自动定位 Anker Make Studio / eufyMake Studio.app。"
  printf "           请直接把「应用程序」里的 Studio 图标拖进此终端窗口后按回车: "
  read -r manual_input || true
  # Strip leading/trailing whitespace, quotes, and Finder backslash-escaped spaces
  manual_input="$(printf '%s' "$manual_input" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e "s/^['\"]//" -e "s/['\"]$//" -e 's/\\ / /g')"
  if [[ -d "$manual_input" ]]; then
    STUDIO_BIN="$(resolve_app_executable "$manual_input" || true)"
    if [[ -n "$STUDIO_BIN" ]]; then
      printf '%s\n' "$manual_input" > "$SAVED_APP_FILE" 2>/dev/null || true
    fi
  elif [[ -x "$manual_input" ]]; then
    STUDIO_BIN="$manual_input"
    printf '%s\n' "$manual_input" > "$SAVED_APP_FILE" 2>/dev/null || true
  fi
  if [[ -z "$STUDIO_BIN" ]]; then
    echo "[CraftKit] 未识别到有效的 Studio 程序路径，已退出。" >&2
    exit 1
  fi
fi

echo "[CraftKit] 运行环境: Node ${NODE_VER} (${NODE_BIN})"
echo "[CraftKit] 目标程序: ${STUDIO_BIN}"
echo "[CraftKit] 正在打包最新插件..."
"$NODE_BIN" "$ROOT/host/build-bundle.mjs"

# 3. Launch or attach to Studio on loopback CDP port 9230
STUDIO_PROC_NAME="$(basename "$STUDIO_BIN")"
LAUNCH_APP_BUNDLE=""
if [[ -n "$APP_PATH" && -d "$APP_PATH" && "$APP_PATH" == *.app ]]; then
  LAUNCH_APP_BUNDLE="$APP_PATH"
elif [[ "$STUDIO_BIN" == *".app/Contents/MacOS/"* ]]; then
  LAUNCH_APP_BUNDLE="${STUDIO_BIN%%/Contents/MacOS/*}"
fi

if ! curl -fsS --max-time 1 "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1; then
  if pgrep -x "$STUDIO_PROC_NAME" >/dev/null 2>&1; then
    echo ""
    echo "[CraftKit] 检测到 eufyMake Studio 已在运行，但未开启插件调试端口 ${CDP_PORT}。"
    # F11: 默认取消（[y/N]），绝不默认重启或自动 pkill -KILL 破坏未保存画布与进行中的打印
    printf "           请确认画布已保存；输入 Y 并回车安全重启载入插件（直接回车或 N 取消）[y/N]: "
    read -r ans || true
    if [[ ! "$ans" =~ ^[Yy]$ ]]; then
      echo "[CraftKit] 已取消重启，未关闭正在运行的 Studio。"
      exit 0
    fi
    echo "[CraftKit] 正在请求 eufyMake Studio 优雅退出..."
    # P2-05: AppleScript 失败时不再自动回退 pkill -TERM，需经用户明确确认
    if ! osascript -e 'tell application id "com.anker.pceufyMake" to quit' 2>/dev/null; then
      printf "[CraftKit] 无法通过系统事件优雅通知 Studio 退出；输入 T 发送终止信号，直接回车取消并手动退出: "
      read -r term_ans || true
      if [[ ! "$term_ans" =~ ^[Tt]$ ]]; then
        echo "[CraftKit] 已取消，请手动保存关闭 Studio 后重新运行。"
        exit 0
      fi
      pkill -TERM -x "$STUDIO_PROC_NAME" 2>/dev/null || true
    fi
    for _ in 1 2 3 4 5 6 7 8; do
      pgrep -x "$STUDIO_PROC_NAME" >/dev/null 2>&1 || break
      sleep 0.5
    done
    if pgrep -x "$STUDIO_PROC_NAME" >/dev/null 2>&1; then
      printf "[CraftKit] Studio 仍在等待关闭（可能存在未保存弹窗或打印任务），输入 F 强制结束，直接回车取消: "
      read -r force_ans || true
      if [[ ! "$force_ans" =~ ^[Ff]$ ]]; then
        echo "[CraftKit] 已取消强制结束，请手动保存关闭 Studio 后重新运行。"
        exit 0
      fi
      pkill -KILL -x "$STUDIO_PROC_NAME" 2>/dev/null || true
      sleep 1
    fi
  fi
  echo "[CraftKit] 正在启动 eufyMake Studio（开启本地插件端口 ${CDP_PORT}）..."
  # 优先通过 LaunchServices (open -a) 启动 .app 包，确保 macOS 本地网络/摄像头 TCC 权限归属 Studio 而非终端
  if [[ -n "$LAUNCH_APP_BUNDLE" && -d "$LAUNCH_APP_BUNDLE" ]] && command -v open >/dev/null 2>&1; then
    open -a "$LAUNCH_APP_BUNDLE" --args --remote-debugging-port="$CDP_PORT"
  else
    nohup "$STUDIO_BIN" --remote-debugging-port="$CDP_PORT" </dev/null >/dev/null 2>&1 &
  fi
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if curl -fsS --max-time 1 "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
else
  echo "[CraftKit] 检测到 Studio 已在端口 ${CDP_PORT} 运行，直接热挂载插件..."
fi

# 4. Start CraftKit injector (silent background daemon by default, auto-exits 15s after Studio closes)
stop_existing_daemon
if [[ "$FOREGROUND" -eq 1 ]]; then
  echo "[CraftKit] 前台调试模式运行中（按 Ctrl+C 停止）..."
  exec "$NODE_BIN" "$ROOT/host/em_inject.mjs" --port "$CDP_PORT" --watch
fi

echo "[CraftKit] 正在启动后台静默守护进程..."
nohup "$NODE_BIN" "$ROOT/host/em_inject.mjs" --port "$CDP_PORT" --watch --auto-exit --log-file </dev/null >/dev/null 2>&1 &
DAEMON_PID=$!
disown "$DAEMON_PID" 2>/dev/null || true

OK=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 0.3
  if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
    break
  fi
  if curl -fsS --max-time 1 "http://127.0.0.1:${SPRITE_PORT}/__craftkit/health" >/dev/null 2>&1; then
    OK=1
    break
  fi
done

if [[ "$OK" -eq 1 ]] || kill -0 "$DAEMON_PID" 2>/dev/null; then
  echo ""
  echo "[CraftKit] ✓ 插件已成功载入，并在后台静默守护（PID ${DAEMON_PID}）！"
  echo "[CraftKit]   · 现在可以直接关闭此终端窗口，插件会继续正常运行；"
  echo "[CraftKit]   · 关闭 eufyMake Studio 后，后台守护会在 15 秒内自动退出不占内存。"
  exit 0
else
  echo "[CraftKit] 后台守护进程启动异常，请查看 desktop/craftkit.log 排查。" >&2
  exit 1
fi
