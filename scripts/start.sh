#!/usr/bin/env bash
set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "🚀 Menjalankan seluruh bot via PM2 (ecosystem.config.js)..."
pm2 start ecosystem.config.js
pm2 save
pm2 status
