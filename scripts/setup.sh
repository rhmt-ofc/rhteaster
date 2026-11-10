#!/usr/bin/env bash
set -e

# ==============================================================================
# Setup & Deployment Script untuk Rhteaster Bot Ecosystem
# Menginisialisasi dependencies, direktori kerja, PM2, dan konfigurasi bot.
# ==============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "======================================================"
echo " [Rhteaster] Memulai Setup Bot Ecosystem..."
echo " Target Direktori: $ROOT_DIR"
echo "======================================================"

# 1. Cek Node.js & NPM
if ! command -v node >/dev/null 2>&1; then
    echo "❌ Node.js belum terpasang! Silakan pasang Node.js v20+ terlebih dahulu."
    exit 1
fi
echo "✔ Node.js: $(node -v)"
echo "✔ NPM: $(npm -v)"

# 2. Cek & Pasang PM2 jika belum ada
if ! command -v pm2 >/dev/null 2>&1; then
    echo "⚙ Memasang PM2 secara global..."
    npm install -g pm2
fi
echo "✔ PM2: $(pm2 -v)"

# 3. Setup Dependencies Telegram Bot
echo "------------------------------------------------------"
echo "📦 Memasang dependencies Telegram Bot..."
cd "$ROOT_DIR/telegram-bot"
npm install --omit=dev
mkdir -p downloads

# 4. Setup Dependencies WhatsApp Bot
echo "------------------------------------------------------"
echo "📦 Memasang dependencies WhatsApp Bot..."
cd "$ROOT_DIR/whatsapp-bot"
npm install --omit=dev
mkdir -p session_auth output_videos temp_tasks data/pending_people

# 5. Verifikasi Config
cd "$ROOT_DIR"
if [ ! -f "telegram-bot/config.js" ]; then
    echo "⚠️ telegram-bot/config.js tidak ditemukan, buat dari template bila perlu."
fi
if [ ! -f "whatsapp-bot/config.js" ]; then
    echo "⚠️ whatsapp-bot/config.js tidak ditemukan, buat dari template bila perlu."
fi

echo "======================================================"
echo "✅ Instalasi dependencies selesai tuntas!"
echo "Untuk menjalankan bot dengan PM2:"
echo "   pm2 start ecosystem.config.js"
echo "   pm2 save"
echo "======================================================"
