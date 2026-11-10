# WhatsApp Agent Bot (Antigravity & Baileys)

Autonomous, multi-modal WhatsApp Assistant Bot powered by WhiskeySockets/Baileys and Google Gemini / Antigravity Agent CLI.

## ✨ Key Features
- **Antigravity AI Agent Runtime**: Full terminal, code execution, web search, document generation, and filesystem control.
- **Multimodal Handler**: Seamless processing of images, videos, audio, PDF documents, and text.
- **Dynamic Personas**: Automatic distinction between Owner (Super-Admin) and Guest users.
- **TikTok Media Extractor**: Direct, watermark-free video downloads with chained AI workflow support.
- **Interactive CRM & Daily Reporter**: Automated daily status reports and multi-account state tracking.
- **Queueing & State Recovery**: Safe process management with PM2 auto-restart and rate limiting.

## 📁 Architecture
- `index.js`: Main bot entrypoint, Baileys socket connection, and message event listeners.
- `config.js`: Core configurations, admin contact, and runtime binary paths.
- `agyAccountManager.js`: Multi-account profile orchestrator for Antigravity agents.
- `interactiveHelper.js`: Carousel, interactive buttons, and CRM reply generators.
- `crmHelper.js`: Customer Relationship Management logic and lead tracking.
- `dailyReporter.js`: Scheduled health reporting and system metric dispatcher.
- `nativeTools.js`: Native utility suite for rapid media conversion and file manipulation.
- `tiktokHelper.js`: Fast video downloader and resolver.
- `userManager.js`: User tier management, roles, and access control list.
- `archive/backups/`: Historical code revisions and backup snapshots.

## 🚀 Deployment
```bash
# Install dependencies
npm install

# Start process with PM2
pm2 start index.js --name "wa-bot"
```
