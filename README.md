# Rhteaster — VPS Bot Ecosystem & Unified DevOps Hub

Repositori terpadu arsitektur bot VPS untuk **Tuan Rahmat (rhmt-ofc)**. Menggabungkan seluruh bot dan fungsionalitas manajemen sistem dalam satu repositori yang siap dideploy kapan saja saat migrasi ke VPS baru.

---

## 📁 Struktur Repositori

```text
rhteaster/
├── ecosystem.config.js       # PM2 Master Configuration (tg-bot & wa-bot)
├── package.json              # Root project manager & shortcut scripts
├── .gitignore                # Proteksi session Baileys, logs, dan binaries
├── README.md                 # Panduan komprehensif setup & operasi
│
├── telegram-bot/             # Agency AI Super-Admin & DevOps Telegram Bot
│   ├── index.js              # Entrypoint bot (Telegraf, multi-command, router)
│   ├── config.js             # Konfigurasi bot, token, dan API key
│   ├── model_config.json     # Konfigurasi active model AI
│   └── tools/                # Modul eksekusi agen, AI router, monitoring, switch akun
│       ├── aiAgent.js        # Runtime eksekutor task agen (AGY CLI)
│       ├── aiRouter.js       # Heuristic intent classifier
│       ├── accountManager.js # Manajemen & rotasi akun Google AI
│       ├── systemMonitor.js  # Monitoring CPU, RAM, disk, proses PM2
│       ├── terminal.js       # Safe terminal shell executor
│       ├── mediaHandler.js   # Pemroses foto, dokumen, unduhan
│       ├── modelManager.js   # Pengatur model AI
│       └── nineRouter.js     # Integrasi 9Router AI gateway
│
├── whatsapp-bot/             # Antigravity Agent WhatsApp Bot (Baileys)
│   ├── index.js              # Core handler Baileys socket & message listener
│   ├── config.js             # Konfigurasi bot WA & nomor owner
│   ├── agyAccountManager.js  # Manajemen multi-akun & rotasi token AI
│   ├── nativeTools.js        # Eksekusi terminal, YouTube dl, sistem
│   ├── remotionHelper.js     # Engine otomasi render video pendek & subtitle
│   ├── dailyReporter.js      # Laporan berkala harian status bot
│   ├── hotReloader.js        # Auto-reload modul tanpa disconnect Baileys
│   ├── nineRouterHelper.js   # Sinkronisasi token/gateway 9Router
│   ├── userManager.js        # Hak akses, whitelist, kuota pengguna
│   └── data/                 # Penyimpanan state & whitelist
│
└── scripts/                  # Shell scripts otomasi VPS
    ├── setup.sh              # One-command installer & dependency builder
    ├── start.sh              # Menjalankan bot via PM2
    └── stop.sh               # Menghentikan bot via PM2
```

---

## ⚡ Panduan Setup di VPS Baru (One-Command Deployment)

Ketika Anda baru saja membeli atau beralih ke VPS baru, ikuti langkah berikut untuk langsung mengaktifkan semua bot:

### 1. Clone Repositori
```bash
git clone https://github.com/rhmt-ofc/rhteaster.git
cd rhteaster
```

### 2. Jalankan Script Setup Otomatis
```bash
bash scripts/setup.sh
```
*Script ini otomatis memeriksa Node.js v20+, menginstal PM2 jika belum ada, serta memasang seluruh dependencies (`npm install`) untuk `telegram-bot` dan `whatsapp-bot`.*

### 3. Konfigurasi Kunci & Token (Jika Diperlukan)
- **Telegram Bot:** Sesuaikan token di `telegram-bot/config.js`
- **WhatsApp Bot:** Pastikan nomor owner di `whatsapp-bot/config.js` sesuai

### 4. Jalankan Bot via PM2
```bash
npm start
# atau:
bash scripts/start.sh
```

### 5. Login / Pairing WhatsApp Pertama Kali
Khusus untuk WhatsApp bot, pada saat pertama kali dijalankan di VPS baru, lihat log untuk memindai QR Code atau pairing code:
```bash
pm2 logs wa-bot
```

Simpan konfigurasi PM2 agar otomatis jalan saat VPS restart:
```bash
pm2 startup
pm2 save
```

---

## 🛠️ Manajemen Perintah Harian (Quick Commands)

Jalankan perintah-perintah ini langsung dari direktori `rhteaster`:

| Perintah | Deskripsi |
| :--- | :--- |
| `npm run status` | Melihat status proses semua bot di PM2 |
| `npm run start` | Menjalankan `tg-bot` dan `wa-bot` |
| `npm run stop` | Menghentikan semua bot |
| `npm run restart`| Me-restart semua bot secara aman |
| `npm run logs:tg`| Memantau live log Telegram Bot |
| `npm run logs:wa`| Memantau live log WhatsApp Bot |

---

## 🔒 Keamanan & Pemeliharaan Sesi
- Sesi autentikasi WhatsApp (`whatsapp-bot/session_auth/`) dan unduhan sementara (`telegram-bot/downloads/`) otomatis dikecualikan dari Git melalui `.gitignore` untuk mencegah kebocoran kredensial pribadi.
- Repositori ini bersifat **Private** di akun GitHub `rhmt-ofc`.
