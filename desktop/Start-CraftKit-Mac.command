#!/usr/bin/env bash
cd "$(dirname "$0")"
chmod +x ./start-studio-mac.sh 2>/dev/null || true
exec /bin/bash ./start-studio-mac.sh "$@"
