# Agency Telegram Bot (@agency_rdev_bot)

Antigravity AI DevOps Assistant untuk Telegram milik Tuan Rahmat (`@rAi_engine`).

## Identitas & Akses
- **Bot**: `@agency_rdev_bot`
- **Owner ID**: `8343466107` (`@rAi_engine`)
- **Status Akses**: Super-Admin Owner Only (pengguna lain otomatis ditolak)
- **Service PM2**: `tg-bot`

## Fitur Utama
1. **Terminal Shell Prompt**:
   - `$ <perintah>` atau `> <perintah>`
   - Contoh: `$ pm2 status`, `$ df -h`, `$ ls -la`
   - Output > 3500 karakter otomatis dikirim sebagai dokumen teks.
2. **Antigravity AI Agent**:
   - `.agen <tugas>` atau `/agen <tugas>`: Mode kerja otonom mendalam
   - `.ai <pertanyaan>` atau `/ai <pertanyaan>`: AI fast query
   - Chat langsung: Tanya jawab AI
3. **Monitoring Sistem VPS**:
   - `/status` atau `.status`: Uptime, RAM, Disk, CPU, PM2
   - `/pm2` atau `.pm2`: Status lengkap proses PM2
