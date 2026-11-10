#!/usr/bin/env bash
set -e

echo "🛑 Menghentikan tg-bot dan wa-bot di PM2..."
pm2 stop tg-bot wa-bot || true
pm2 status
