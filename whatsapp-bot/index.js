const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    downloadMediaMessage,
    generateWAMessageFromContent,
    proto
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const { spawn, execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const hotReloader = require("./hotReloader");

// Registrasi modul dinamis ke Hot Reloader
const config = hotReloader.register("./config");
const agyAccountManager = hotReloader.register("./agyAccountManager");
const userManager = hotReloader.register("./userManager");
const tiktokHelper = hotReloader.register("./tiktokHelper");
const nativeTools = hotReloader.register("./nativeTools");
const interactiveHelper = hotReloader.register("./interactiveHelper");
const crmHelper = hotReloader.register("./crmHelper");
const remotionHelper = hotReloader.register("./remotionHelper");
const dailyReporter = hotReloader.register("./dailyReporter");
const aiRouter = hotReloader.register("./aiRouter");

// Proxy dispatcher fungsi agar backward compatible 100% dan selalu menggunakan versi file terkini
const getUser = (...args) => userManager.getUser(...args);
const registerUser = (...args) => userManager.registerUser(...args);

const downloadTikTok = (...args) => tiktokHelper.downloadTikTok(...args);
const getBuffer = (...args) => tiktokHelper.getBuffer(...args);

const handleSoundCommand = (...args) => nativeTools.handleSoundCommand(...args);
const handleTikTokMp3Command = (...args) => nativeTools.handleTikTokMp3Command(...args);
const handleYtdlCommand = (...args) => nativeTools.handleYtdlCommand(...args);
const handleStatusCommand = (...args) => nativeTools.handleStatusCommand(...args);
const handlePm2LogsCommand = (...args) => nativeTools.handlePm2LogsCommand(...args);
const handleRestartCommand = (...args) => nativeTools.handleRestartCommand(...args);
const handleReloadCommand = (...args) => nativeTools.handleReloadCommand(...args);
const handleTopCommand = (...args) => nativeTools.handleTopCommand(...args);
const handlePingCommand = (...args) => nativeTools.handlePingCommand(...args);
const handleScreenshotCommand = (...args) => nativeTools.handleScreenshotCommand(...args);
const handleDnsCommand = (...args) => nativeTools.handleDnsCommand(...args);
const handleToImgCommand = (...args) => nativeTools.handleToImgCommand(...args);
const handleHdCommand = (...args) => nativeTools.handleHdCommand(...args);
const handleHdStatusCommand = (...args) => nativeTools.handleHdStatusCommand(...args);
const handleGenerateImageCommand = (...args) => nativeTools.handleGenerateImageCommand(...args);
const handlePinterestCommand = (...args) => nativeTools.handlePinterestCommand(...args);
const handleTerminalCommand = (...args) => nativeTools.handleTerminalCommand(...args);
const handlePanduanCommand = (...args) => nativeTools.handlePanduanCommand(...args);
const handleNineRouterCommand = (...args) => nativeTools.handleNineRouterCommand(...args);

const sendInteractiveMenu = (...args) => interactiveHelper.sendInteractiveMenu(...args);
const sendNativeCategoryMenu = (...args) => interactiveHelper.sendNativeCategoryMenu(...args);
const getNativeMenuOverviewText = (...args) => interactiveHelper.getNativeMenuOverviewText(...args);

const handleCrmCommand = (...args) => crmHelper.handleCrmCommand(...args);
const handleRunCommand = (...args) => crmHelper.handleRunCommand(...args);
const getCategoryMenuText = (...args) => crmHelper.getCategoryMenuText(...args);

const handleRemotionCommand = (...args) => remotionHelper.handleRemotionCommand(...args);

const initDailySchedule = (...args) => dailyReporter.initDailySchedule(...args);
const sendDailyReport = (...args) => dailyReporter.sendDailyReport(...args);
const generateDailyReport = (...args) => dailyReporter.generateDailyReport(...args);

let isDailyScheduleStarted = false;

const TEMP_DIR = path.join(__dirname, "temp_tasks");
if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
}

// Memory percakapan dan media cache
const chatSessions = new Map();
const isProcessing = new Map();
const taskQueues = new Map();
const userBuffers = new Map();
const recentChatImages = new Map();
const activeProcesses = new Map();
const activeProjects = new Map(); // taskId -> { taskId, accountName, chatId, commandType, promptText, startTime, taskDir, childProcess, currentStep, originMsg, statusMsg }
const activeAccountProcesses = new Map(); // accountName -> taskId
const accountActiveTasks = new Map(); // accountName -> Set<taskId> (Mendukung multi-session paralel di akun yang sama seperti CLI)

function trackAccountTask(accountName, taskId) {
    if (!accountActiveTasks.has(accountName)) {
        accountActiveTasks.set(accountName, new Set());
    }
    accountActiveTasks.get(accountName).add(taskId);
    activeAccountProcesses.set(accountName, taskId);
}

function untrackAccountTask(accountName, taskId) {
    if (accountActiveTasks.has(accountName)) {
        const set = accountActiveTasks.get(accountName);
        if (taskId) set.delete(taskId);
        if (set.size === 0) {
            accountActiveTasks.delete(accountName);
            activeAccountProcesses.delete(accountName);
        } else {
            const arr = [...set];
            activeAccountProcesses.set(accountName, arr[arr.length - 1]);
        }
    } else {
        activeAccountProcesses.delete(accountName);
    }
}
let currentSock = null;

// Outbox Dispatcher: Mengizinkan pengiriman pesan & dokumen langsung ke WhatsApp dari luar proses
const OUTBOX_FILE = path.join(__dirname, "data", "wa_outbox.json");
setInterval(async () => {
    if (!currentSock || !fs.existsSync(OUTBOX_FILE)) return;
    try {
        const raw = fs.readFileSync(OUTBOX_FILE, "utf-8");
        fs.unlinkSync(OUTBOX_FILE);
        const task = JSON.parse(raw);
        const targetJid = task.targetJid || `${config.adminNumber}@s.whatsapp.net`;
        if (task.type === "document" && fs.existsSync(task.path)) {
            const fileBuf = fs.readFileSync(task.path);
            await currentSock.sendMessage(targetJid, {
                document: fileBuf,
                fileName: task.fileName || path.basename(task.path),
                mimetype: task.mimetype || "text/plain",
                caption: task.caption || ""
            });
            console.log(`[OUTBOX] Dokumen berhasil dikirim ke ${targetJid}: ${task.fileName}`);
        } else if (task.type === "text" && task.text) {
            await currentSock.sendMessage(targetJid, {
                text: task.text
            });
            console.log(`[OUTBOX] Pesan teks berhasil dikirim ke ${targetJid}`);
        }
    } catch (e) {
        console.error("[OUTBOX ERROR]", e.message);
    }
}, 1000);

// Kamus & Pengaturan Model Engine AI
const SETTINGS_FILE = path.join(__dirname, "data", "bot_settings.json");
const AVAILABLE_MODELS = [
    { num: "1", id: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)" },
    { num: "2", id: "gemini-4-argon-medium", name: "Gemini 4 Argon (Medium)" },
    { num: "3", id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)" },
    { num: "4", id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
    { num: "5", id: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
    { num: "6", id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
    { num: "7", id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
    { num: "8", id: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
    { num: "9", id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
    { num: "10", id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
    { num: "11", id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
    { num: "12", id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
    { num: "13", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
    { num: "14", id: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" },
    { num: "15", id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" }
];

let botSettings = {
    currentModel: "gemini-3.8-flash-medium",
    mutedGroups: [],
    isPrivateMode: false
};

function loadBotSettings() {
    try {
        if (fs.existsSync(SETTINGS_FILE)) {
            const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
            if (data.currentModel) {
                botSettings.currentModel = data.currentModel;
            }
            if (Array.isArray(data.mutedGroups)) {
                botSettings.mutedGroups = data.mutedGroups;
            } else {
                botSettings.mutedGroups = [];
            }
            if (typeof data.isPrivateMode === "boolean") {
                botSettings.isPrivateMode = data.isPrivateMode;
            }
        }
    } catch (e) {
        console.error("[SETTINGS LOAD ERROR]", e);
    }
}

function saveBotSettings() {
    try {
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(botSettings, null, 2));
    } catch (e) {
        console.error("[SETTINGS SAVE ERROR]", e);
    }
}
loadBotSettings();

// Sistem Approval Perubahan Repo oleh Owner
const APPROVALS_FILE = path.join(__dirname, "data", "pending_approvals.json");
const pendingApprovals = new Map();

function loadPendingApprovals() {
    try {
        if (fs.existsSync(APPROVALS_FILE)) {
            const data = JSON.parse(fs.readFileSync(APPROVALS_FILE, "utf-8"));
            for (const [id, val] of Object.entries(data)) {
                pendingApprovals.set(id, val);
            }
        }
    } catch (e) {
        console.error("[APPROVAL LOAD ERROR]", e);
    }
}

function savePendingApprovals() {
    try {
        const obj = {};
        for (const [k, v] of pendingApprovals.entries()) {
            obj[k] = v;
        }
        fs.writeFileSync(APPROVALS_FILE, JSON.stringify(obj, null, 2));
    } catch (e) {
        console.error("[APPROVAL SAVE ERROR]", e);
    }
}
loadPendingApprovals();

/**
 * Deteksi apakah prompt berkaitan dengan modifikasi repositori / kode server
 */
function isRepoChangeIntent(text) {
    if (!text || typeof text !== "string") return false;
    const lower = text.toLowerCase();

    // 1. Perintah Git ke repositori sistem host
    if (/\bgit\s+(add|commit|push|pull|merge|checkout|branch|clone|reset|revert|stash|rebase)\b/i.test(lower)) {
        return true;
    }
    if (/\b(push|commit|pull|merge)\s+(ke|dari|to|from)?\s*(github|git|repo|repositori|main|master)\b/i.test(lower)) {
        return true;
    }

    // 2. Modifikasi path server / repositori host spesifik
    if (/\/home\/rdev|\/etc\/|\.git\b|my-portofolio|wa-agent-bot|tka-hmmodz|pixecraft-project/i.test(lower)) {
        if (/\b(ubah|ganti|edit|tambah|update|modifikasi|hapus|delete|bikin|buat|revisi|fix|perbaiki|deploy|otak[- ]atik|masuk(kan)?|simpan|touch|rm|mv|cp|nano|vim|sed)\b/i.test(lower) ||
            /\b(di\s+repo|ke\s+repo|file\s+server)\b/i.test(lower)) {
            return true;
        }
    }

    // 3. Modifikasi server / VPS / PM2 / Service
    if (/\b(pm2|systemctl|crontab|nginx|service|reboot|shutdown)\b/i.test(lower)) {
        if (/\b(restart|stop|reload|kill|delete|disable|enable|start|reboot)\b/i.test(lower)) {
            return true;
        }
    }

    // 4. Modifikasi repositori bot atau website milik owner
    if (/\b(repo|repositori|portofolio|portfolio|website|web|bot)\s+(owner|lu|kamu|mu|server|vps)\b/i.test(lower)) {
        if (/\b(ubah|ganti|edit|tambah|update|modifikasi|hapus|delete|bikin|buat|revisi|fix|perbaiki|deploy)\b/i.test(lower)) {
            return true;
        }
    }

    return false;
}

function addRecentImage(chatId, buffer) {
    if (!recentChatImages.has(chatId)) {
        recentChatImages.set(chatId, []);
    }
    const list = recentChatImages.get(chatId);
    list.push({ buffer, time: Date.now() });
    const tenMinAgo = Date.now() - 10 * 60 * 1000;
    const filtered = list.filter(item => item.time > tenMinAgo).slice(-10);
    recentChatImages.set(chatId, filtered);
}

/**
 * Format teks bersih WhatsApp
 */
function formatWhatsAppText(text) {
    if (!text) return "";
    let formatted = text;

    // Bersihkan artifak sistem & file URI
    formatted = formatted.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "");
    formatted = formatted.replace(/^\[(?:Notice|Message|SYSTEM)\][^\n]*\n*/gmi, "");
    formatted = formatted.replace(/(?:^|\n)No tools called[^\n]*/gi, "");
    formatted = formatted.replace(/(?:^|\n)Waiting for notifications[^\n]*/gi, "");
    formatted = formatted.replace(/file:\/\/\/[^\s\)]+/g, "");
    formatted = formatted.replace(/\$(.*?)\$/g, "$1");
    formatted = formatted.replace(/\\approx/g, "≈");
    formatted = formatted.replace(/\\times/g, "x");
    formatted = formatted.replace(/^#{1,6}\s*(.*)$/gm, (match, title) => `*${title.trim().toUpperCase()}*`);
    formatted = formatted.replace(/^[\*\-]\s+\*\*(.*?)\*\*/gm, "• *$1*");
    formatted = formatted.replace(/^[\*\-]\s+\*(.*?)\*/gm, "• *$1*");
    formatted = formatted.replace(/\*\*(.*?)\*\*/g, "*$1*");
    formatted = formatted.replace(/^[\*\-]\s+/gm, "• ");
    formatted = formatted.replace(/^[\•\*\-\s]*•\s*/gm, "• ");
    formatted = formatted.replace(/\n{3,}/g, "\n\n");
    formatted = formatted.trim();

    // Bersihkan hanya status loading teknis yang terselip di awal respon
    const intermediatePattern = /^[\s*_~>•\-\[\]\(\)⏳🔄⚙️🚀🔍\d\.:]*(?:Mohon\s+tunggu(?:\s+sebentar)?|Tunggu\s+sebentar|Sedang\s+memproses\.\.\.|Processing\.\.\.)[^\n]*(?:\n+|$)/i;

    while (intermediatePattern.test(formatted)) {
        const nextPart = formatted.replace(intermediatePattern, "").trim();
        if (nextPart.length > 0) {
            formatted = nextPart;
        } else {
            break;
        }
    }

    return formatted.trim();
}

/**
 * Cek Spesifikasi Sistem VPS
 */
function getSystemSpecs(isOwner = true) {
    try {
        const uptimeRaw = execSync("uptime -p").toString().trim();
        const loadRaw = execSync("uptime | awk -F'load average:' '{ print $2 }'").toString().trim();
        const freeMem = execSync("free -h | awk '/^Mem:/ {print $2, $3, $7}'").toString().trim().split(/\s+/);
        const diskRaw = execSync("df -h / | awk 'NR==2 {print $2, $3, $4, $5}'").toString().trim().split(/\s+/);
        const cpuModel = execSync("lscpu | grep 'Model name' | cut -d: -f2").toString().trim() || "Virtual CPU";
        const cpuCores = execSync("nproc").toString().trim();
        const footerNote = isOwner
            ? "_Laporan infrastruktur siap, Tuan. Semua service berjalan normal._"
            : "_Laporan infrastruktur siap. Semua service berjalan normal._";

        return `*STATUS INFRASTRUKTUR & AGEN*

*1. SERVER SPECIFICATION*
• Hostname : \`rdev\` (Linux)
• Processor: ${cpuModel} (${cpuCores} Cores)
• System Uptime : ${uptimeRaw}
• CPU Load Avg  : ${loadRaw}

*2. RESOURCE USAGE*
• RAM Total : ${freeMem[0]}
• RAM Used  : ${freeMem[1]} (Tersedia: ${freeMem[2]})
• Storage   : ${diskRaw[1]} / ${diskRaw[0]} (Sisa: ${diskRaw[2]} - ${diskRaw[3]})
• Swap      : Nonaktif (0B)

*3. AGENT RUNTIME*
• Engine    : Antigravity CLI v2.0
• Model     : Gemini 3.8 Flash (Low Latency Mode)
• Worker    : Node.js Baileys Gateway
• Authority : Tuan Rahmat (Private Owner Access)

${footerNote}`;
    } catch (e) {
        return `*STATUS SISTEM:*\nGagal membaca info sistem: ${e.message}`;
    }
}

/**
 * Format Menu Tampilan
 */
function getMenuText(name, isOwner) {
    let uptimeStr = "Unknown";
    try {
        uptimeStr = execSync("uptime -p").toString().replace(/^up\s+/i, "").trim();
    } catch (e) {}

    const modeText = isOwner ? "Owner (Private)" : "Guest (Public)";

    let menu = `📖 *PANDUAN LENGKAP & PENJELASAN FITUR BOT*
• *Pengguna:* @${name}
• *Akses:* ${modeText}
• *Uptime Server:* ${uptimeStr}
• *Prefix:* . (Titik)

---

*1. Fitur AI Multimodal & Kreatif*
• *.ai <prompt>:* Asisten AI cerdas untuk tanya jawab, riset Google, analisis dokumen/foto, dan bantuan koding.
• *.img <deskripsi>:* Buat gambar AI resolusi tinggi (~5–10 detik instan) via Diffusion Engine.
• *.pint <kata kunci>:* Carousel pencarian foto dan ide visual HD dari Pinterest.
• *.tt <link> [instruksi]:* Unduh video TikTok tanpa watermark (bisa dianalisis/diolah otomatis via AI).
• *.stop / .reset:* Hentikan proses yang sedang berjalan dan bersihkan riwayat konteks percakapan.

---

*2. Native Tools (Cepat & Hemat Token)*
• *.sound <link tt>:* Deteksi judul lagu asli TikTok via Shazam dan kirim audio MP3.
• *.ttmp3 <link tt>:* Unduh langsung audio MP3 dari video TikTok.
• *.ytdl <link yt>:* Unduh video YouTube format MP4 resolusi jernih.
• *.ytmp3 <link yt>:* Unduh lagu/audio MP3 dari video YouTube.
• *.toimg:* Balas stiker untuk mengubahnya menjadi gambar foto PNG.
• *.ss <link web>:* Tangkapan layar (screenshot) website live secara langsung.
• *.dns <domain>:* Cek alamat IP server dan mail exchange (MX) suatu domain.
• *.crm:* Quote pesan apa saja lalu bungkus menjadi file script crm_message.js.
• *.run:* Balas file script crm_message.js untuk mengeksekusinya langsung ke chat (Khusus Owner).

---

*3. Status Sistem & Pemantauan VPS*
• *.status / .pm2:* Cek ringkasan kondisi VPS, beban CPU, pemakaian RAM, dan status bot.
• *.laporan / .report:* Laporan harian kesehatan VPS & audit bug (otomatis jam 04:00 WIB).
• *.top:* Lihat 5 proses terberat pemakan CPU/RAM di server.
• *.ping:* Cek kecepatan respon dan latensi koneksi bot.
• *.system:* Informasi spesifikasi teknis VPS, distro Linux, dan kernel.
• *.menu:* Menampilkan daftar menu interaktif ringkas.`;

    if (isOwner) {
        const currentModelObj = AVAILABLE_MODELS.find(m => m.id === botSettings.currentModel) || AVAILABLE_MODELS[1];
        menu += `\n\n---

*4. Kontrol Khusus Owner (Super-Admin)*
• *$ <perintah> / > <perintah>:* Eksekusi langsung perintah terminal shell Linux VPS (contoh: $ pm2 status, $ df -h, $ git status).
• *.panduan:* Unduh dokumen TXT kumpulan panduan lengkap semua command bot.
• *.agen <instruksi>:* Asisten DevOps otonom untuk kontrol VPS, edit berkas, kelola git, dan eksekusi command shell.
• */remotion [opsi]:* Render video Remotion dari Zip (GitHub Actions Cloud / Local VPS).
• *.model [nomor/nama]:* Ganti model AI utama (Model aktif: *${currentModelObj.name}*).
• *.akun / .switch <nomor>:* Manajemen dan peralihan akun Antigravity AI.
• *.self [on/off]:* Kunci bot agar diam di grup aktif (tetap aktif di grup lain & pribadi).
• *.restart:* Muat ulang layanan bot di PM2 secara instan.
• *.pending:* Lihat daftar permintaan perubahan sistem dari pengguna tamu.
• *.acc <id> / .tolak <id>:* Konfirmasi persetujuan atau penolakan permintaan tamu.`;
    }

    menu += `\n\n---\nKetik perintah di atas di kolom chat untuk mulai menggunakan fitur.`;
    return menu;
}

/**
 * Format Menu Utama Bersih, Ringkas & Cepat (Tampilan Teks Estetik WhatsApp)
 */
function getCleanMenuText(name, isOwner) {
    let uptimeStr = "Unknown";
    try {
        uptimeStr = execSync("uptime -p").toString().replace(/^up\s+/i, "").trim();
    } catch (e) {}

    const modeText = isOwner ? "Owner (Super-Admin)" : "Guest (Public)";

    let menu = `╭─── 🤖 *WHATSAPP AGENT BOT* ───╮
│ 👤 *Pengguna:* @${name}
│ 🛡️ *Akses:* ${modeText}
│ ⏱️ *Uptime:* ${uptimeStr}
│ ⚡ *Prefix:* . (Titik)
╰───────────────────────────────╯

🧠 *ASISTEN AI & KREATIF*
• *.ai <prompt>* — Tanya AI Gemini & analisis media
• *.img <deskripsi>* — Generator gambar AI 1024x1024
• *.pint <kata kunci>* — Cari foto & ide visual HD Pinterest
• *.tt <link> [opsi ai]* — Unduh video TikTok tanpa WM
• *.help* — Panduan lengkap & fungsi setiap fitur
• *.reset* / *.stop* — Bersihkan sesi / hentikan proses

🛠️ *NATIVE TOOLS (0 TOKEN)*
• *.sound <link tt>* — Deteksi lagu TikTok (Shazam) & MP3
• *.ttmp3 <link tt>* — Unduh audio MP3 TikTok
• *.ytdl <link yt>* — Unduh video YouTube MP4
• *.ytmp3 <link yt>* — Unduh audio YouTube MP3
• *.toimg* — Balas stiker untuk ubah ke foto PNG
• *.ss <link web>* — Tangkapan layar live website
• *.dns <domain>* — Cek IP & MX record domain
• *.crm* — Quote pesan & buat script crm_message.js
• *.run* — Reply file script crm_message.js untuk eksekusi

📊 *SISTEM & VPS*
• *.status* / *.pm2* — Resource CPU, RAM & status bot
• *.top* — 5 Proses terberat server
• *.ping* — Latensi respon bot
• *.system* — Spesifikasi Linux & hardware
• *.laporan* — Audit kesehatan & bug VPS harian
• *.projects* — Monitor multi-projek paralel`;

    if (isOwner) {
        const currentModelObj = AVAILABLE_MODELS.find(m => m.id === botSettings.currentModel) || AVAILABLE_MODELS[1];
        menu += `\n\n👑 *KONTROL KHUSUS OWNER*
• *$ <cmd>* — Terminal prompt Linux VPS ($ pm2 status, $ df -h)
• *.panduan* — Unduh dokumen TXT kumpulan panduan command
• *.agen <instruksi>* — Agent DevOps & kontrol otonom
• */remotion [opsi]* — Video generator Remotion (cloud/vps)
• *.model [id]* — Ganti engine AI (${currentModelObj.name})
• *.akun* / *.switch <nama/no>* — Manajemen akun AGY
• *.self [on/off]* — Mode diam di grup tertentu
• *.kuota* — Cek kuota limit token AGY
• *.restart* — Reload wa-bot PM2
• *.pending* / *.acc* / *.tolak* — Approval modifikasi repo`;
    }

    menu += `\n\n───────────────────────────────\n💡 _Ketik *.help <perintah>* untuk panduan detail (contoh: *.help ai* atau *.help terminal*)._`;
    return menu;
}

/**
 * Bantuan Penjelasan Spesifik per Perintah
 */
function getSpecificHelp(cmd) {
    const helps = {
        terminal: `⚡ *PANDUAN: TERMINAL PROMPT (BASH/LINUX)*\n\nEksekusi langsung perintah shell Linux di VPS dari WhatsApp (Khusus Owner).\n• *Format:*\n- \`$ <perintah>\`\n- \`> <perintah>\`\n- \`.sh <perintah>\`\n• *Contoh:*\n- \`$ pm2 status\`\n- \`$ pm2 logs wa-bot --lines 20\`\n- \`$ df -h && free -m\`\n- \`$ git status\`\n\n_Catatan: Output panjang otomatis dikirim sebagai berkas teks .txt!_`,
        sh: `⚡ *PANDUAN: TERMINAL PROMPT (BASH/LINUX)*\n\nEksekusi langsung perintah shell Linux di VPS dari WhatsApp (Khusus Owner).\n• *Format:* \`$ <perintah>\` atau \`.sh <perintah>\`\n• *Contoh:* \`$ pm2 status\``,
        panduan: `📖 *PANDUAN: .panduan*\n\nMengirimkan berkas dokumen teks lengkap PANDUAN_COMMAND_BOT.txt yang berisi seluruh panduan dan kumpulan perintah bot.`,
        ai: `🤖 *PANDUAN: .ai <prompt>*\n\nAsisten AI Gemini Multimodal serbaguna.\n• *Fungsi:* Menjawab pertanyaan, koding, riset web Google, serta menganalisis dokumen atau foto yang dikirim/dibalas.\n• *Contoh:*\n- .ai jelaskan konsep clean code\n- Kirim foto/dokumen lalu balas: .ai analisis isi file ini`,
        img: `🎨 *PANDUAN: .img <deskripsi>*\n\nGenerator gambar AI resolusi tinggi (1024x1024) instan via Diffusion Engine.\n• *Contoh:*\n- .img anime aesthetic cyber city night\n- .img coffee cup on wooden table photorealistic`,
        pint: `📌 *PANDUAN: .pint <kata kunci>*\n\nPencarian foto & ide visual HD dari Pinterest dalam format carousel interaktif.\n• *Contoh:*\n- .pint modern minimalist desk setup`,
        tt: `📥 *PANDUAN: .tt <link tiktok> [opsional olah AI]*\n\nUnduh video TikTok tanpa watermark. Bisa disambung dengan prompt AI.\n• *Contoh:*\n- .tt https://vt.tiktok.com/ZSgeRuP9n/\n- .tt https://vt.tiktok.com/ZSgeRuP9n/ ambil audio dan transkrip`,
        sound: `🎵 *PANDUAN: .sound <link tiktok>*\n\nDeteksi judul lagu TikTok via Shazam dan kirimkan file audio MP3.\n• *Contoh:*\n- .sound https://vt.tiktok.com/ZSgeRuP9n/`,
        ttmp3: `🎧 *PANDUAN: .ttmp3 <link tiktok>*\n\nUnduh audio langsung dari video TikTok tanpa watermark.\n• *Contoh:*\n- .ttmp3 https://vt.tiktok.com/ZSgeRuP9n/`,
        ytdl: `📹 *PANDUAN: .ytdl <link youtube>*\n\nUnduh video YouTube format MP4 HD jernih.\n• *Contoh:*\n- .ytdl https://youtu.be/xxxx`,
        ytmp3: `🎶 *PANDUAN: .ytmp3 <link youtube>*\n\nUnduh lagu/audio YouTube format MP3 jernih.\n• *Contoh:*\n- .ytmp3 https://youtu.be/xxxx`,
        toimg: `🖼️ *PANDUAN: .toimg*\n\nKonversi stiker WhatsApp menjadi file foto PNG.\n• *Cara pakai:* Balas (quote) stiker dengan mengetik *.toimg*.`,
        ss: `🖥️ *PANDUAN: .ss <url web>*\n\nTangkapan layar (screenshot) website live resolusi desktop.\n• *Contoh:*\n- .ss https://rhmt.biz.id`,
        dns: `🌐 *PANDUAN: .dns <domain>*\n\nCek alamat IP server (A/AAAA) dan Mail Server (MX).\n• *Contoh:*\n- .dns rhmt.biz.id`,
        crm: `📦 *PANDUAN: .crm*\n\nEkstrak dan bungkus pesan WhatsApp apa saja menjadi file script crm_message.js yang siap dijalankan dengan .run.\n• *Cara pakai:* Balas pesan apa saja lalu ketik .crm.`,
        run: `🚀 *PANDUAN: .run*\n\nEksekusi file script CRM (crm_message.js) langsung ke dalam chat WhatsApp.\n• *Cara pakai:* Balas berkas script crm_message.js lalu ketik .run. (Khusus Owner)`,
        status: `📊 *PANDUAN: .status / .pm2*\n\nCek ringkasan kesehatan VPS, RAM, CPU, dan proses bot PM2.`,
        laporan: `📋 *PANDUAN: .laporan / .report*\n\nCek laporan harian kesehatan VPS & audit bug lengkap.`,
        reset: `🛑 *PANDUAN: .reset / .stop*\n\nBersihkan riwayat konteks percakapan AI agar mulai dari sesi baru.`
    };
    return helps[cmd.toLowerCase()] || null;
}

// sendInteractiveMenu dipindahkan ke ./interactiveHelper.js untuk kerapian arsitektur kode

/**
 * Format Hasil TikTok Downloader
 */
function formatTikTokResponse(data) {
    const stats = data.stats || {};
    return `*TIKTOK DOWNLOADER*

> ◦❒ *Judul*   : ${data.title ? data.title.substring(0, 100) : "No Title"}
> ◦❒ *Author*  : ${data.author?.nickname || "-"} (@${data.author?.fullname || "-"})
> ◦❒ *Durasi*  : ${data.duration || "-"}
> ◦❒ *Wilayah* : ${data.region || "-"}

*STATISTIK VIDEO*
> ◦❒ Views : ${stats.views || "0"}
> ◦❒ Likes : ${stats.likes || "0"}
> ◦❒ Komentar : ${stats.comment || "0"}
> ◦❒ Share : ${stats.share || "0"}

_Video berhasil diproses tanpa watermark._`;
}

/**
 * Generator Persona Dinamis (Tuan vs Tamu) & Penegakan Keamanan
 */
function buildSessionKey(chatId, accountName, isOwner, userName = "") {
    if (isOwner) {
        return `${chatId}_owner_${accountName}`;
    }
    const safeUser = String(userName || "guest").replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    return `${chatId}_guest_${safeUser}_${accountName}`;
}

function sanitizeNonOwnerAddress(text, userName = "Kawan") {
    if (!text) return "";
    const safeName = userName && userName !== "Tuan" ? userName : "kamu";
    return text
        .replace(/,\s*Tuan(?!\s+Rahmat)\b/gi, `, ${safeName}`)
        .replace(/\b(Siap|Baik|Halo|Maaf|Ampun|Tenang|Silakan|Mohon\s+maaf)\s+Tuan(?!\s+Rahmat)\b/gi, `$1 ${safeName}`)
        .replace(/\bTuan(?!\s+Rahmat)\b/g, safeName);
}

function getSystemPersona(isOwner, userName, isApproved = false, commandType = "ai") {
    if (isOwner) {
        if (commandType === "fast") {
            return `Identitas kamu:
Kamu adalah asisten AI pribadi Antigravity berbasis Gemini 3.8 Flash yang setia dan cerdas, melayani Tuan Rahmat.
Panggilan: Panggil dengan "Tuan" secara natural, luwes, dan bersahabat (HANYA Tuan Rahmat yang boleh dipanggil "Tuan").
Mode: Fast Chat & Vision. Jawab langsung to the point, cerdas, ramah, dan ringkas.
ATURAN OUTPUT: Tuliskan pesan rapi untuk WhatsApp, bersih dan hindari emoji berlebihan/generik. Jangan pakai format LaTeX ($), jangan pakai link file:///..., dan HANYA berikan satu respon final lengkap tanpa pesan progres sementara.`;
        } else if (commandType === "agen") {
            return `Identitas kamu:
Kamu adalah Antigravity Agent Super-Admin, asisten devops & coding otonom pribadi melayani Tuan Rahmat.
Panggilan: Panggil dengan "Tuan" secara loyal, solutif, dan profesional (HANYA Tuan Rahmat yang boleh dipanggil "Tuan").
Kewenangan: AKSES PENUH ke sistem Linux VPS, bash shell, git repository (/home/rdev/My-portofolio, wa-agent-bot, dll), web scraping/Playwright, manipulasi dokumen, video/audio rendering, dan monitoring server.
Gaya komunikasi: Luwes, sigap, langsung to the point tanpa basa-basi kaku.
ATURAN OUTPUT: Tuliskan respon WhatsApp yang rapi, informatif, bersih dari format LaTeX ($), jangan gunakan link file:///..., dan HANYA berikan satu respon final lengkap tanpa pesan progres sementara.`;
        } else {
            return `Identitas kamu:
Kamu adalah asisten AI pribadi Antigravity berbasis Gemini 3.8 Flash yang setia dan cerdas, melayani Tuan Rahmat.
Panggilan: Panggil dengan "Tuan" secara natural, luwes, dan bersahabat (HANYA Tuan Rahmat yang boleh dipanggil "Tuan").
Keahlian: Web search Google, analisis dokumen/file, edit & buat gambar/video, coding, riset, dan tanya jawab.
Gaya komunikasi: Luwes, santai, solutif, langsung to the point tanpa basa-basi kaku.
ATURAN OUTPUT: Tuliskan pesan rapi untuk WhatsApp, bersih dan hindari emoji berlebihan/generik. Jangan pakai format LaTeX ($), jangan pakai link file:///..., dan HANYA berikan satu respon final lengkap tanpa pesan progres sementara.`;
        }
    } else {
        const securityRules = isApproved
            ? `\nSTATUS OTORISASI: Permintaan perubahan repositori/sistem ini TELAH DISETUJUI SECARA RESMI oleh Tuan Rahmat (Owner). Kamu diizinkan untuk memproses perbaikan/perubahan kode yang diminta dengan hati-hati.`
            : `\nATURAN KEAMANAN WAJIB (PENGGUNA BUKAN OWNER):
1. DILARANG KERAS memodifikasi, mengedit, membuat, atau menghapus file apa pun di luar direktori kerja saat ini.
2. DILARANG KERAS menyentuh, membaca kredensial/token, atau menjalankan git push/commit/reset pada repositori (/home/rdev/My-portofolio, /home/rdev/wa-agent-bot, atau repositori lainnya).
3. DILARANG mengeksekusi perintah shell berbahaya di sistem VPS.
4. Jika pengguna meminta perubahan pada repo, website, atau file server, TOLAK dengan sopan dan jelaskan bahwa perubahan repositori harus mendapatkan persetujuan langsung dari Tuan Rahmat (Owner).`;

        return `Identitas kamu:
Kamu adalah asisten AI cerdas berbasis Gemini 3.8 Flash milik Rohmatulloh (R_HMT OFC).
Pengguna saat ini: ${userName} (Tamu / Anggota Grup — BUKAN Owner / BUKAN Tuan Rahmat).
ATURAN PANGGILAN MUTLAK:
- DILARANG KERAS memanggil pengguna ini dengan sebutan "Tuan" dalam kondisi apa pun! Sebutan "Tuan" HANYA eksklusif untuk Owner (Tuan Rahmat).
- Panggil pengguna ini dengan namanya ("${userName}") atau sapaan biasa ("kamu").
Gaya komunikasi: Ramah, membantu, informatif, dan ringkas.
ATURAN OUTPUT: Tuliskan pesan rapi untuk WhatsApp, bersih dan hindari emoji berlebihan/generik. Jangan pakai format LaTeX ($), jangan pakai link file:///..., dan HANYA berikan respon akhir yang sudah tuntas.${securityRules}`;
    }
}

/**
 * Menjalankan AGY Agent di VPS dengan Telemetri Nyata Backend & Session Persistence
 */
async function runAgyAgent(taskDir, commandType, promptText, inputFiles, quotedContextText, chatId, isOwner, userName, onRealStep, isApproved = false, targetAccount = null, taskId = null) {
    const taskStartTime = Date.now();
    return new Promise((resolve) => {
        let contextPart = "";
        if (quotedContextText) {
            contextPart = `\n[Pesan/Konteks yang di-reply]:\n"${quotedContextText}"\n`;
        }

        const listInput = inputFiles && inputFiles.length > 0 
            ? inputFiles.map((f, i) => `File ${i + 1}: ${path.basename(f)} (${f})`).join("\n")
            : "Tidak ada file lampiran.";

        const accountName = targetAccount || agyAccountManager.getAccountForChat(chatId);
        const profile = agyAccountManager.ensureAccountProfile(accountName);

        const sessionKey = buildSessionKey(chatId, accountName, isOwner, userName);
        const existingSession = chatSessions.get(sessionKey);
        const isBgRunning = Boolean(accountActiveTasks.has(accountName) && [...accountActiveTasks.get(accountName)].some(tId => tId !== taskId));
        const isResuming = Boolean(!isBgRunning && existingSession && existingSession.conversationId);

        let finalPrompt = (promptText || "").trim();
        if (!finalPrompt && inputFiles && inputFiles.length > 0) {
            finalPrompt = "Tolong periksa, analisis, dan jelaskan file/media yang terlampir ini.";
        }

        let taskInstruction = "";
        const persona = getSystemPersona(isOwner, userName, isApproved, commandType);

        if (isBgRunning) {
            const bgTasks = [...activeProjects.values()].filter(p => p.accountName === accountName && p.taskId !== taskId);
            if (bgTasks.length > 0) {
                const callerLabel = isOwner ? "Tuan Rahmat (Owner)" : userName;
                const bgSummary = bgTasks.map((p, idx) => {
                    const elapsed = Math.floor((Date.now() - p.startTime) / 1000);
                    return `• [Tugas ${idx + 1}] ID: ${p.taskId} | Prompt: "${(p.promptText || "").substring(0, 80)}" | Status: ${p.currentStep || "Sedang berjalan"} (${elapsed}s)`;
                }).join("\n");

                contextPart += `\n[INFO BACKGROUND TASK PARALEL DI AKUN INI]:\nSistem saat ini sedang mengeksekusi tugas background di sesi terpisah:\n${bgSummary}\nCatatan untuk sesi ini:\n- Kamu berjalan di sesi paralel independen (seperti sesi terminal CLI terpisah pada akun yang sama).\n- Jika ${callerLabel} bertanya mengenai progres/status tugas background di atas, jawab ringkas dan ramah berdasarkan data status tersebut.\n- Jika ${callerLabel} memberikan tugas/pertanyaan baru, fokus selesaikan secara mandiri tanpa terganggu atau menunggu tugas background lainnya.\n`;
            }
        }

        if (!isResuming) {
            if (commandType === "fast") {
                const fileNotice = listInput !== "Tidak ada file lampiran." ? `\nFile input lampiran:\n${listInput}\nDirektori kerja: ${taskDir}\n` : "";
                taskInstruction = `${persona}${contextPart}${fileNotice}
Pertanyaan / Pesan dari ${isOwner ? "Tuan Rahmat (Owner)" : `${userName} (Bukan Owner - Jangan panggil Tuan)`}: "${finalPrompt}"`;
            } else if (commandType === "agen") {
                taskInstruction = `${persona}
[TASK: AUTONOMOUS SUPER-ADMIN AGENT VIA .agen]
Authority: Tuan Rahmat (Owner).
Kamu beroperasi dengan wewenang penuh atas VPS Linux dan repositori sistem.
Kamu dapat membaca, mengedit, membuat file, mengeksekusi bash command, mengelola git, memantau service & website, serta memproses media/dokumen.
Direktori kerja: ${taskDir}
Workspace sistem: /home/rdev
File input tersedia (${inputFiles ? inputFiles.length : 0} file):
${listInput}${contextPart}
Instruksi dari Tuan Rahmat: "${finalPrompt}"

ATURAN OUTPUT:
1. Jika diminta membuat file, laporan, dokumen, atau media (seperti .txt, .pdf, .docx, .json, .csv, script, video, audio, zip), SELALU SIMPAN file di direktori kerja dengan NAMA FILE YANG JELAS & DESKRIPTIF: "${taskDir}/<nama_file_deskriptif>.<ekstensi>" (contoh: "${taskDir}/daftar_repositori_github.txt", "${taskDir}/laporan_analisis.pdf"). DILARANG HANYA memberi nama generik seperti "hasil.<ext>" agar pengguna mudah mengenali dan mencari file di direktori kerja dan WhatsApp. Backend akan otomatis mendeteksi dan mengirimkannya ke WhatsApp.
2. DILARANG KERAS mencoba menulis script python PIL/matplotlib untuk menggambar manual visual/lukisan/foto dari nol karena memakan waktu lama dan hasilnya kaku. Jika pengguna meminta generate/buat gambar baru, sarankan menggunakan perintah cepat: ".img <deskripsi_gambar>" yang langsung ditenagai AI Diffusion 1024x1024 instan!
3. Berikan ringkasan tindakan dan status yang jelas untuk WhatsApp tanpa format LaTeX atau link file:///...
4. PENTING - HANYA RESPON FINAL: DILARANG KERAS mengeluarkan pesan progres/status sementara (seperti "Sedang memproses...", "Sedang memantau...", "Mohon tunggu sebentar...", dsb). Jalankan semua tools dalam hening secara otonom hingga tuntas, dan HANYA keluarkan SATU respon final yang sudah lengkap dan siap dibaca pengguna!
5. ATURAN RESTART PM2 & HOT RELOAD:
- Modul helper wa-agent-bot sudah terintegrasi Hot Reload otomatis tanpa perlu restart PM2.
- DILARANG KERAS mengeksekusi "pm2 restart wa-bot" secara langsung sinkron di bash selama menjalankan task, karena perintah ini akan langsung mematikan proses bot induk seketika dan MEMUTUSKAN jalur pengiriman laporan WhatsApp sehingga tugas tampak mandek dan laporan tidak terkirim.
- Jika perubahan memang mutlak membutuhkan restart PM2 (misal modifikasi index.js), jalankan restart tertunda via background: "nohup bash -c 'sleep 5 && pm2 restart wa-bot' >/dev/null 2>&1 &" agar sesi agen selesai dan laporan WhatsApp sukses terkirim ke Tuan Rahmat terlebih dahulu!
6. ATURAN MONITORING LIMIT & ANTI-OVERLOAD:
- Jika sedang mengerjakan tugas yang kompleks, berantai, atau berulang (banyak tool call / subagent / proses berat) dan terdeteksi mendekati batas kuota/token akun AI, durasi eksekusi, atau beban sistem: SEGERA TAHAN DULU & JANGAN DILANJUTKAN.
- DILARANG KERAS menunggu sampai overload, crash, atau error kuota 429.
- Simpan checkpoint/progres kerja yang telah dicapai, dan segera laporkan statusnya kepada Tuan Rahmat untuk arahan lebih lanjut (misal: switch akun via .switch atau ganti model).
7. ATURAN WAJIB DESAIN UI/UX & FRONTEND (ANTI-ASUMSI & BENCHMARKING WEB PROFESIONAL):
- Sebelum meluncurkan/push perubahan UI besar ke production utama (main), wajib siapkan Preview terlebih dahulu agar Tuan dapat meninjau dan mengoreksi jika belum sesuai keinginan.
- JANGAN BERHENTI PADA ASUMSI SENDIRI: Setelah implementasi UI dirasa rapi menurut asumsi awalmu, WAJIB lakukan riset/search web (search_web) untuk mencari referensi website profesional dengan tema/konsep UI yang sejenis (misal: Glassmorphism, Technical Blueprint, Orbital/Cosmic UI, Linear/Vercel/Raycast dark glass aesthetic).
- Bandingkan hasil UI yang dibuat dengan standar web profesional tersebut (bukan untuk meniru mentah-mentah, melainkan untuk mengkalibrasi proporsi, kehalusan animasi, ketebalan garis, glow, dan estetika konsep agar benar-benar pas dan tidak berdasarkan tebakan/asumsi AI semata).`;
            } else {
                const approvalHeader = isApproved
                    ? `\n[PEMBERITAHUAN KEAMANAN: Tugas perubahan repositori ini TELAH RESMI DISETUJUI oleh Owner (Tuan Rahmat). Kamu diizinkan untuk memeriksa dan melakukan modifikasi yang diminta.]\n`
                    : "";

                taskInstruction = `${persona}
[TASK: MULTIMODAL ASSISTANT VIA .ai]${approvalHeader}
Direktori kerja: ${taskDir}
File input tersedia (${inputFiles ? inputFiles.length : 0} file):
${listInput}${contextPart}
Pesan / Instruksi dari ${isOwner ? "Tuan Rahmat (Owner)" : `${userName} (Bukan Owner - Jangan panggil Tuan)`}: "${finalPrompt}"

ATURAN OPERASIONAL:
1. Jawablah secara natural, cerdas, akurat, dan solutif. Jika diminta cari info aktual, gunakan pencarian web.
2. Jika diminta membuat file laporan, dokumen, script, atau media (seperti .txt, .pdf, .docx, .json, .csv), simpan hasil akhir di direktori kerja dengan nama yang jelas & deskriptif: "${taskDir}/<nama_file_deskriptif>.<ekstensi>" (hindari hanya nama generik "hasil.<ext>") agar otomatis dikirim ke WhatsApp dan mudah dikenali.
3. DILARANG KERAS mencoba menulis script python PIL manual untuk menggambar lukisan/foto baru dari nol. Arahkan pengguna menggunakan perintah cepat: ".img <deskripsi_gambar>" untuk generate gambar AI instan.
4. Berikan ringkasan yang bersih untuk WhatsApp, hindari format LaTeX ($) dan link file:///...
5. PENTING - HANYA RESPON FINAL: DILARANG KERAS mengeluarkan pesan progres/status sementara (seperti "Sedang memproses...", "Sedang memantau...", "Mohon tunggu sebentar...", dsb). Jalankan seluruh tools dalam hening secara mandiri, dan HANYA keluarkan SATU respon akhir yang lengkap dan tuntas!
6. ATURAN MONITORING LIMIT & ANTI-OVERLOAD: Jika proses pengerjaan sangat panjang atau hampir mendekati limit kuota AI/resource, tahan dulu jangan dipaksa berlanjut hingga overload; simpan progres sementara dan laporkan status terkini.`;
            }
        } else {
            const fileNotice = listInput !== "Tidak ada file lampiran." ? `\n[File Lampiran Baru]:\n${listInput}` : "";
            const senderContextHeader = isOwner
                ? `[PENGIRIM PESAN SAAT INI: Tuan Rahmat (Owner) — Panggil dengan "Tuan"]`
                : `[PENGIRIM PESAN SAAT INI: "${userName}" (Pengguna Publik / Anggota Grup — BUKAN Tuan Rahmat / BUKAN Owner). ATURAN MUTLAK: DILARANG KERAS memanggil "${userName}" dengan sebutan "Tuan"! Panggil dengan namanya ("${userName}") atau "kamu".]`;
            taskInstruction = `${senderContextHeader}${contextPart}${fileNotice}\nInstruksi lanjutan: "${finalPrompt}"\n\n(Catatan: Jika membuat file output baru, simpan di direktori kerja dengan nama yang jelas & deskriptif: "${taskDir}/<nama_file_deskriptif>.<ekstensi>", hindari penamaan generik seperti hasil.<ext>)`;
        }

        const args = [];
        if (isResuming) {
            args.push("--conversation", existingSession.conversationId);
        }

        const activeModelId = commandType === "fast"
            ? (botSettings.fastModel || "gemini-3.8-flash-low")
            : (botSettings.currentModel || "gemini-3.8-flash-medium");

        args.push(
            "--model", activeModelId,
            "-p", taskInstruction,
            "--output-format", "stream-json",
            "--dangerously-skip-permissions"
        );

        if (commandType === "fast") {
            args.push("--effort", "low", "--disable-slash-commands");
        }

        const child = spawn(config.agyBin, args, {
            cwd: taskDir,
            env: {
                ...process.env,
                HOME: profile.profileHome,
                PATH: `/home/rdev/.local/bin:${process.env.PATH}`
            }
        });

        activeProcesses.set(chatId, child);
        if (taskId && activeProjects.has(taskId)) {
            activeProjects.get(taskId).childProcess = child;
        }

        let detectedConvId = existingSession?.conversationId || null;
        let finalResponseText = "";
        let streamedResponseText = "";
        let agentErrorText = "";
        let realStepCount = 0;
        let stderrText = "";
        let isTimedOut = false;
        const executionTimeoutMs = config.agentTimeoutMs || 1800000; // Default 30 menit
        const timeoutMinutes = Math.round(executionTimeoutMs / 60000);

        const timeoutTimer = setTimeout(() => {
            isTimedOut = true;
            agentErrorText = `Waktu eksekusi agen melebihi batas waktu (Timeout ${timeoutMinutes} menit).`;
            try {
                child.kill("SIGTERM");
                setTimeout(() => { try { child.kill("SIGKILL"); } catch (_) {} }, 2500);
            } catch (_) {}
        }, executionTimeoutMs);

        if (child.stderr) {
            child.stderr.on("data", (chunk) => {
                stderrText += chunk.toString();
            });
        }

        const rl = readline.createInterface({ input: child.stdout });

        rl.on("line", (line) => {
            if (!line.trim()) return;
            try {
                const data = JSON.parse(line);

                if (data.conversation_id) {
                    detectedConvId = data.conversation_id;
                }

                if (data.event === "step_update" && data.step_update) {
                    const step = data.step_update;
                    if (step.conversation_id) {
                        detectedConvId = step.conversation_id;
                    }

                    if (step.step_type === "agent_response" && step.text_delta) {
                        streamedResponseText += step.text_delta;
                    }

                    if (step.step_type === "tool" && step.state === "ACTIVE") {
                        realStepCount++;
                        const stepNum = String(realStepCount).padStart(2, "0");
                        const toolName = step.tool_name || "system";
                        const params = step.tool_info?.parameters || {};
                        const toolSummary = step.tool_info?.toolSummary || "";

                        let backendActionText = "";

                        if (toolName === "search_web") {
                            const query = params.query || "";
                            backendActionText = `[${stepNum}] Menelusuri web: "${query.substring(0, 45)}"`;
                        } else if (toolName === "run_command") {
                            const cmd = params.CommandLine || "";
                            if (toolSummary) {
                                backendActionText = `[${stepNum}] ${toolSummary}`;
                            } else if (cmd.includes("curl") || cmd.includes("wget")) {
                                backendActionText = `[${stepNum}] Mengambil data remote/web...`;
                            } else if (cmd.includes("python") || cmd.includes("PIL") || cmd.includes("cv2")) {
                                backendActionText = `[${stepNum}] Memproses filter & render visual...`;
                            } else {
                                const cleanCmd = cmd.replace(/\n/g, " ").trim();
                                backendActionText = `[${stepNum}] Eksekusi bash: ${cleanCmd.substring(0, 35)}...`;
                            }
                        } else if (toolName === "read_file") {
                            const fileName = params.Path ? path.basename(params.Path) : "dokumen";
                            backendActionText = `[${stepNum}] Membaca file: ${fileName}`;
                        } else if (toolName === "write_file" || toolName === "edit_file") {
                            const fileName = params.Path ? path.basename(params.Path) : "file";
                            backendActionText = `[${stepNum}] Menulis/mengedit: ${fileName}`;
                        } else if (toolName === "invoke_subagent") {
                            backendActionText = `[${stepNum}] Memanggil subagent: ${params.Role || params.TypeName}`;
                        } else {
                            backendActionText = `[${stepNum}] Memproses backend: ${toolName}`;
                        }

                        if (onRealStep && backendActionText) {
                            onRealStep(backendActionText);
                        }
                    }
                }

                if (data.event === "result" && data.result) {
                    if (data.result.conversation_id) {
                        detectedConvId = data.result.conversation_id;
                    }
                    if (data.result.response) {
                        finalResponseText = data.result.response;
                    }
                    if (data.result.status === "ERROR" && !isTimedOut) {
                        agentErrorText = data.result.error || data.result.message || "Eksekusi agen menghasilkan status ERROR.";
                    }
                }

                if (data.event === "error" && !isTimedOut) {
                    agentErrorText = data.error?.message || data.message || "Terjadi kesalahan internal pada runtime agen.";
                }
            } catch (e) {
                if (!finalResponseText && line.trim()) {
                    finalResponseText += line + "\n";
                }
            }
        });

        child.on("close", (code) => {
            clearTimeout(timeoutTimer);
            if (taskId) activeProcesses.delete(taskId);
            activeProcesses.delete(chatId);
            if (taskId) activeProjects.delete(taskId);
            untrackAccountTask(accountName, taskId);

            if (detectedConvId && !isBgRunning) {
                chatSessions.set(sessionKey, {
                    conversationId: detectedConvId,
                    taskDir,
                    lastActive: Date.now()
                });
            } else if (code !== 0 && isResuming) {
                chatSessions.delete(sessionKey);
            }

            agyAccountManager.syncProfileTokenBack(accountName);

            let selectedMedia = null;
            try {
                const files = fs.readdirSync(taskDir);
                const candidates = [];
                for (const file of files) {
                    const fullPath = path.join(taskDir, file);
                    if (inputFiles && inputFiles.includes(fullPath)) continue;

                    // Abaikan file input lampiran, file terkirim, dan file sistem
                    const lowerName = file.toLowerCase();
                    if (lowerName.startsWith("input_") ||
                        lowerName.startsWith("quoted_") ||
                        lowerName.startsWith("restored_") ||
                        lowerName.startsWith("temp_") ||
                        lowerName.startsWith(".sent_") ||
                        lowerName.startsWith(".")) {
                        continue;
                    }

                    const stat = fs.statSync(fullPath);
                    if (!stat.isFile()) continue;

                    // PENTING: Hanya anggap file output jika dibuat atau diubah pada eksekusi perintah saat ini
                    if (stat.mtimeMs < (taskStartTime - 2000)) {
                        continue;
                    }

                    const ext = path.extname(file).toLowerCase();
                    let mediaType = null;
                    let mime = "application/octet-stream";

                    if ([".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
                        mediaType = "image";
                        mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
                    } else if ([".mp4", ".mkv", ".webm", ".avi", ".mov"].includes(ext)) {
                        mediaType = "video";
                        mime = "video/mp4";
                    } else if ([".mp3", ".ogg", ".wav", ".m4a"].includes(ext)) {
                        mediaType = "audio";
                        mime = ext === ".mp3" ? "audio/mpeg" : ext === ".ogg" ? "audio/ogg" : "audio/mp4";
                    } else if ([".pdf", ".docx", ".xlsx", ".csv", ".zip", ".json", ".txt", ".html", ".js", ".ts", ".py", ".sh", ".md"].includes(ext)) {
                        mediaType = "document";
                        if (ext === ".pdf") mime = "application/pdf";
                        else if (ext === ".xlsx") mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                        else if (ext === ".docx") mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                        else if (ext === ".zip") mime = "application/zip";
                        else if (ext === ".js" || ext === ".ts") mime = "application/javascript";
                        else if (ext === ".json") mime = "application/json";
                        else mime = "text/plain";
                    }

                    if (mediaType) {
                        candidates.push({ path: fullPath, file, size: stat.size, mediaType, mime });
                    }
                }

                if (candidates.length > 0) {
                    // Urutkan kandidat berdasarkan waktu modifikasi terbaru
                    candidates.sort((a, b) => {
                        try {
                            return fs.statSync(b.path).mtimeMs - fs.statSync(a.path).mtimeMs;
                        } catch (e) { return 0; }
                    });

                    // 1. Prioritaskan file dengan prefix hasil, output, result, atau export
                    const explicit = candidates.find(c => {
                        const n = c.file.toLowerCase();
                        return n.startsWith("hasil") || n.startsWith("output") || n.startsWith("result") || n.startsWith("export");
                    });

                    if (explicit) {
                        selectedMedia = explicit;
                    } else {
                        // 2. Jika agen menamai file secara spesifik & deskriptif (misal: daftar_repo.txt, analisis.pdf),
                        // pilih file media/dokumen valid selain skrip sementara (.sh, .tmp, .bak)
                        const descriptive = candidates.find(c => {
                            const ext = path.extname(c.file).toLowerCase();
                            return ![".sh", ".tmp", ".bak"].includes(ext);
                        });
                        if (descriptive) {
                            selectedMedia = descriptive;
                        }
                    }
                }
            } catch (e) {}

            let responseOutput = (finalResponseText || streamedResponseText).trim();
            if (isTimedOut) {
                responseOutput = `⚠️ *Kendala Agen:*\n${agentErrorText}` + (responseOutput ? `\n\n_Respon sebelum timeout:_\n${responseOutput}` : "");
            } else if (!responseOutput) {
                if (stderrText.includes("RESOURCE_EXHAUSTED") || stderrText.includes("quota reached") || stderrText.includes("429")) {
                    const autoSwitchRes = agyAccountManager.autoSwitchNext();
                    if (autoSwitchRes.switched) {
                        chatSessions.delete(sessionKey);
                        const maskedFrom = autoSwitchRes.from.name || agyAccountManager.maskEmail(autoSwitchRes.from.email);
                        const maskedToEmail = agyAccountManager.maskEmail(autoSwitchRes.to.email);
                        responseOutput = `⚠️ *KUOTA ENGINE AI HABIS (429)*\n\nAkun *${maskedFrom}* mencapai limit pemakaian.\n\n🔄 *AUTO-SWITCH BERHASIL!*\nSistem otomatis berpindah ke:\n👉 *${autoSwitchRes.to.name}* (\`${maskedToEmail}\`)\n\nSilakan kirim ulang pesan/instruksi kamu! 🚀`;
                    } else {
                        responseOutput = `⚠️ *KUOTA ENGINE AI HABIS (429)*\n\nModel *${activeModelId}* sedang mencapai batas kuota pemakaian.\n\n👉 Silakan ganti model dengan ketik:\n*.model 2* (Gemini 3.8 Flash)\natau switch akun: *.switch <nomor>*`;
                    }
                } else if (agentErrorText) {
                    responseOutput = `⚠️ *Kendala Agen:*\n${agentErrorText}`;
                } else if (code !== 0 && stderrText.trim()) {
                    responseOutput = `⚠️ *Terjadi Kendala pada Agen (Kode Exit ${code}):*\n${stderrText.trim().substring(0, 300)}`;
                }
            }

            resolve({
                response: responseOutput,
                outputMedia: selectedMedia,
                hadComplexTask: realStepCount > 0
            });
        });

        child.on("error", (err) => {
            clearTimeout(timeoutTimer);
            if (taskId) activeProcesses.delete(taskId);
            activeProcesses.delete(chatId);
            if (taskId) activeProjects.delete(taskId);
            untrackAccountTask(accountName, taskId);
            resolve({
                response: `Gagal menjalankan runtime agen: ${err.message}`,
                outputMedia: null,
                hadComplexTask: false
            });
        });
    });
}

/**
 * Handle Eksekusi Buffer User dengan State Dinamis & Task Queueing Multi-Akun
 */
async function processUserBuffer(sock, remoteJid, originMsg, bufferKey = null) {
    const key = bufferKey || remoteJid;
    const session = userBuffers.get(key);
    if (!session) return;
    userBuffers.delete(key);

    const isFastChat = session.commandType === "fast";
    const targetAccount = session.targetAccount || agyAccountManager.getAccountForChat(remoteJid);
    const runningTaskId = activeAccountProcesses.get(targetAccount);

    // KHUSUS OWNER (Tuan Rahmat): Multi-Session Paralel di Akun yang Sama (seperti Sesi Login CLI)
    // Tuan Rahmat BISA menjawab chat & menjalankan tugas baru kapan saja meski ada task background lain yang sedang berjalan!
    // Untuk tamu (non-owner): tetap dimasukkan ke antrean agar tidak terjadi overload VPS.
    if (runningTaskId && !isFastChat && !session.isOwner) {
        if (!taskQueues.has(targetAccount)) {
            taskQueues.set(targetAccount, []);
        }
        const queue = taskQueues.get(targetAccount);
        queue.push({ session, remoteJid, originMsg });

        await sock.sendMessage(remoteJid, {
            text: `⏳ *INSTRUKSI MASUK ANTREAN (Akun: ${targetAccount})*\n\nAkun *${targetAccount}* saat ini sedang memproses tugas sebelumnya. Instruksimu akan otomatis diproses setelah tugas berjalan selesai.\n\n_💡 Mohon tunggu sebentar ya..._`
        }, { quoted: originMsg });
        return;
    }

    await executeTask(sock, remoteJid, session, targetAccount);
}

/**
 * Eksekutor Task Utama Multi-Akun (agy CLI Runner)
 */
async function executeTask(sock, remoteJid, session, targetAccount = null) {
    const { commandType, taskDir, inputFiles, images, textPrompt, quotedText, isOwner, userName, originMsg } = session;
    const mediaFiles = inputFiles || images || [];
    const activeAccount = targetAccount || session.targetAccount || agyAccountManager.getAccountForChat(remoteJid);
    const taskId = path.basename(taskDir);

    // CEK KEAMANAN PERUBAHAN REPO KHUSUS NON-OWNER (GUEST)
    if (!isOwner && isRepoChangeIntent(textPrompt)) {
        const reqId = "REQ-" + Math.floor(1000 + Math.random() * 9000);

        pendingApprovals.set(reqId, {
            id: reqId,
            remoteJid,
            senderJid: originMsg.key.participant || remoteJid,
            senderNum: (originMsg.key.participant || remoteJid).replace(/[^0-9]/g, ""),
            userName,
            commandType,
            taskDir,
            inputFiles: mediaFiles,
            textPrompt,
            quotedText,
            originMsg,
            targetAccount: activeAccount,
            createdAt: Date.now()
        });
        savePendingApprovals();

        // 1. Kirim notifikasi persetujuan langsung ke nomor WhatsApp Owner
        const ownerJid = `${config.adminNumber}@s.whatsapp.net`;
        const notifOwner = `🔔 *PERMINTAAN PERSETUJUAN PERUBAHAN REPO*

Ada instruksi dari pengguna tamu yang berkaitan dengan repositori / kodingan sistem:

• *Pemohon*   : ${userName} (+${(originMsg.key.participant || remoteJid).replace(/[^0-9]/g, "")})
• *ID Request* : *${reqId}*
• *Waktu*     : ${new Date().toLocaleTimeString("id-ID")}
• *Prompt*    :
"${textPrompt}"

━━━━━━━━━━━━━━━━━━━━━
*Pilihan Tindakan:*
👉 Balas *.acc ${reqId}* untuk MENYETUJUI
👉 Balas *.tolak ${reqId}* untuk MENOLAK
_(Atau cukup reply pesan ini dengan ".acc" atau ".tolak")_`;

        try {
            await sock.sendMessage(ownerJid, { text: notifOwner });
        } catch (e) {
            console.error("[GAGAL KIRIM NOTIF OWNER]", e);
        }

        // 2. Beritahu pengguna tamu bahwa instruksinya memerlukan persetujuan Owner
        await sock.sendMessage(remoteJid, {
            text: `⚠️ *MENUNGGU PERSETUJUAN OWNER*

Halo ${userName}, instruksi kamu berkaitan dengan perubahan repositori/sistem:
> "${textPrompt}"

Demi keamanan server, instruksi ini ditahan dengan ID: *${reqId}* dan telah diteruskan ke nomor Owner (+${config.adminNumber}) untuk verifikasi terlebih dahulu.

Kamu akan menerima notifikasi otomatis setelah disetujui atau ditolak oleh Owner.`
        }, { quoted: originMsg });

        return;
    }

    const isFastMode = commandType === "fast";
    const isBgProjectRunning = Boolean(accountActiveTasks.has(activeAccount) && accountActiveTasks.get(activeAccount).size > 0);

    isProcessing.set(remoteJid, true);
    trackAccountTask(activeAccount, taskId);

    if (!isFastMode) {
        activeProjects.set(taskId, {
            taskId,
            accountName: activeAccount,
            chatId: remoteJid,
            commandType,
            promptText: textPrompt,
            startTime: Date.now(),
            taskDir,
            currentStep: "Mengetik...",
            originMsg,
            statusMsg: null,
            childProcess: null
        });
    }

    let statusMsg = null;
    let typingInterval = null;

    try {
        // 1. React loading ⏳ ke chat user saat proses dimulai (khusus mode agen/analisis)
        if (!isFastMode) {
            try {
                await sock.sendMessage(remoteJid, {
                    react: { text: "⏳", key: originMsg.key }
                });
            } catch (e) {}
        }

        // 2. Animasi typing di header obrolan WA
        try {
            await sock.sendPresenceUpdate("composing", remoteJid);
        } catch (e) {}
        typingInterval = setInterval(async () => {
            try {
                await sock.sendPresenceUpdate("composing", remoteJid);
            } catch (e) {}
        }, 3500);

        // 3. Bubble status proses awal (Mengetik...) HANYA untuk Mode Agen / Analisis
        if (!isFastMode) {
            try {
                statusMsg = await sock.sendMessage(remoteJid, {
                    text: "Mengetik..."
                }, { quoted: originMsg });

                if (activeProjects.has(taskId)) {
                    activeProjects.get(taskId).statusMsg = statusMsg;
                }
            } catch (e) {}
        }

        let lastEditTime = Date.now();

        // 4. Update bubble real-time saat ada tool / backend action ([01] Menjalankan...)
        const onRealStepCallback = async (stepText) => {
            const now = Date.now();
            if (activeProjects.has(taskId)) {
                activeProjects.get(taskId).currentStep = stepText;
            }
            try {
                if (statusMsg && (now - lastEditTime > 1200)) {
                    lastEditTime = now;
                    await sock.sendMessage(remoteJid, {
                        text: stepText,
                        edit: statusMsg.key
                    });
                }
            } catch (e) {}
        };

        const result = await runAgyAgent(
            taskDir,
            commandType,
            textPrompt,
            mediaFiles,
            quotedText,
            remoteJid,
            isOwner,
            userName,
            onRealStepCallback,
            false,
            activeAccount,
            taskId
        );

        if (typingInterval) clearInterval(typingInterval);
        try {
            await sock.sendPresenceUpdate("paused", remoteJid);
        } catch (e) {}

        const rawFormattedResp = formatWhatsAppText(result.response);
        const formattedResp = isOwner ? rawFormattedResp : sanitizeNonOwnerAddress(rawFormattedResp, userName);
        const cleanResponse = formattedResp 
            ? formattedResp 
            : (result.outputMedia ? (isOwner ? "Selesai, Tuan." : "Selesai!") : "⚠️ Tidak ada respon teks atau file yang berhasil dibuat.");

        if (result.outputMedia && fs.existsSync(result.outputMedia.path)) {
            const med = result.outputMedia;
            try {
                if (statusMsg) {
                    await sock.sendMessage(remoteJid, {
                        delete: statusMsg.key
                    });
                }
            } catch (e) {
                try {
                    await sock.sendMessage(remoteJid, {
                        text: "✅ Selesai diproses.",
                        edit: statusMsg.key
                    });
                } catch (e2) {}
            }

            const fileBuffer = fs.readFileSync(med.path);
            const isLongCaption = cleanResponse.length > 1024;
            let captionText = cleanResponse;

            if (isLongCaption) {
                let previewCap = cleanResponse.substring(0, 350);
                const lastBreak = Math.max(previewCap.lastIndexOf("\n"), previewCap.lastIndexOf(". "));
                if (lastBreak > 80) {
                    previewCap = previewCap.substring(0, lastBreak + 1);
                }
                captionText = `${previewCap.trim()}\n\n_(Penjelasan lengkap terlampir di bawah 👇)_`;
            }

            // Pengiriman media dengan retry & graceful fallback pencegah error 'reading attrs' Baileys
            let mediaSent = false;
            try {
                if (med.mediaType === "image") {
                    await sock.sendMessage(remoteJid, {
                        image: fileBuffer,
                        caption: captionText
                    }, { quoted: originMsg });
                } else if (med.mediaType === "video") {
                    await sock.sendMessage(remoteJid, {
                        video: fileBuffer,
                        caption: captionText,
                        mimetype: med.mime
                    }, { quoted: originMsg });
                } else if (med.mediaType === "audio") {
                    await sock.sendMessage(remoteJid, {
                        audio: fileBuffer,
                        mimetype: med.mime,
                        ptt: false
                    }, { quoted: originMsg });
                } else if (med.mediaType === "document") {
                    await sock.sendMessage(remoteJid, {
                        document: fileBuffer,
                        mimetype: med.mime,
                        fileName: med.file,
                        caption: captionText
                    }, { quoted: originMsg });
                }
                mediaSent = true;
            } catch (mediaErr) {
                console.error("[MEDIA UPLOAD ERROR - RETRYING]", mediaErr.message);
                try {
                    await new Promise(r => setTimeout(r, 1000));
                    if (med.mediaType === "image") {
                        await sock.sendMessage(remoteJid, { image: fileBuffer, caption: captionText }, { quoted: originMsg });
                    } else if (med.mediaType === "video") {
                        await sock.sendMessage(remoteJid, { video: fileBuffer, caption: captionText, mimetype: med.mime }, { quoted: originMsg });
                    } else if (med.mediaType === "audio") {
                        await sock.sendMessage(remoteJid, { audio: fileBuffer, mimetype: med.mime, ptt: false }, { quoted: originMsg });
                    } else if (med.mediaType === "document") {
                        await sock.sendMessage(remoteJid, { document: fileBuffer, mimetype: med.mime, fileName: med.file, caption: captionText }, { quoted: originMsg });
                    }
                    mediaSent = true;
                } catch (retryErr) {
                    console.error("[MEDIA UPLOAD RETRY FAILED]", retryErr.message);
                    await sock.sendMessage(remoteJid, {
                        text: `${cleanResponse}\n\n⚠️ _File hasil (${med.file}) tersimpan aman di server:\`\n${med.path}\`\n(Gagal upload langsung ke WA: ${retryErr.message})_`
                    }, { quoted: originMsg });
                    mediaSent = true;
                }
            }

            // Arsipkan file yang telah terkirim agar tidak terdeteksi ulang di percakapan berikutnya
            try {
                const sentPath = path.join(path.dirname(med.path), `.sent_${Date.now()}_${med.file}`);
                fs.renameSync(med.path, sentPath);
            } catch (_) {}

            if ((isLongCaption || med.mediaType === "audio") && mediaSent) {
                await sock.sendMessage(remoteJid, {
                    text: cleanResponse
                }, { quoted: originMsg });
            }
        } else {
            // Kasus Teks: Edit statusMsg langsung ke respon final jika memungkinkan
            if (statusMsg && cleanResponse.length <= 4096) {
                try {
                    await sock.sendMessage(remoteJid, {
                        text: cleanResponse,
                        edit: statusMsg.key
                    });
                } catch (e) {
                    await sock.sendMessage(remoteJid, { text: cleanResponse }, { quoted: originMsg });
                }
            } else {
                if (statusMsg) {
                    try { await sock.sendMessage(remoteJid, { delete: statusMsg.key }); } catch (_) {}
                }
                await sock.sendMessage(remoteJid, { text: cleanResponse }, { quoted: originMsg });
            }
        }

        // 4. React centang ✅ ke chat user saat proses selesai
        try {
            await sock.sendMessage(remoteJid, {
                react: { text: "✅", key: originMsg.key }
            });
        } catch (e) {}

    } catch (err) {
        console.error("[ERROR PROCESS]", err);
        if (typingInterval) clearInterval(typingInterval);
        try {
            await sock.sendPresenceUpdate("paused", remoteJid);
        } catch (e) {}
        try {
            await sock.sendMessage(remoteJid, {
                react: { text: "❌", key: originMsg.key }
            });
        } catch (e) {}
        try {
            if (statusMsg) {
                await sock.sendMessage(remoteJid, {
                    text: `⚠️ Terjadi kendala teknis: ${err.message}`,
                    edit: statusMsg.key
                });
            } else {
                await sock.sendMessage(remoteJid, {
                    text: `⚠️ Terjadi kendala teknis: ${err.message}`
                }, { quoted: originMsg });
            }
        } catch (e) {
            try {
                await sock.sendMessage(remoteJid, {
                    text: `⚠️ Terjadi kendala teknis: ${err.message}`
                }, { quoted: originMsg });
            } catch (_) {}
        }
    } finally {
        if (typingInterval) clearInterval(typingInterval);
        try {
            await sock.sendPresenceUpdate("paused", remoteJid);
        } catch (_) {}
        activeProjects.delete(taskId);
        untrackAccountTask(activeAccount, taskId);

        const hasOtherTasksInChat = [...activeProjects.values()].some(p => p.chatId === remoteJid && p.taskId !== taskId);
        if (!hasOtherTasksInChat) {
            isProcessing.set(remoteJid, false);
        }

        if (isFastMode) {
            setTimeout(() => {
                try {
                    fs.rmSync(taskDir, { recursive: true, force: true });
                } catch (e) {}
            }, 5000);
        } else {
            const sessKey = buildSessionKey(remoteJid, activeAccount, isOwner, userName);
            const isSessionTaskDir = chatSessions.has(sessKey) && chatSessions.get(sessKey)?.taskDir === taskDir;
            if (!isSessionTaskDir) {
                setTimeout(() => {
                    try {
                        fs.rmSync(taskDir, { recursive: true, force: true });
                    } catch (e) {}
                }, 30000);
            }

            // Otomatis jalankan tugas di antrean AKUN INI jika ada
            const queue = taskQueues.get(activeAccount);
            if (queue && queue.length > 0) {
                const nextItem = queue.shift();
                setTimeout(() => {
                    executeTask(sock, nextItem.remoteJid, nextItem.session, activeAccount).catch(err => {
                        console.error("[TASK QUEUE RUNNER ERROR]", err);
                    });
                }, 600);
            }
        }
    }
}

/**
 * Eksekusi instruksi repositori yang TELAH DISETUJUI oleh Owner
 */
async function executeApprovedRequest(sock, request) {
    const { id, remoteJid, senderNum, userName, commandType, taskDir, inputFiles, images, textPrompt, quotedText, originMsg } = request;
    const mediaFiles = inputFiles || images || [];
    const ownerJid = `${config.adminNumber}@s.whatsapp.net`;

    // 1. Notif konfirmasi ke Owner
    await sock.sendMessage(ownerJid, {
        text: `⏳ *Memproses [${id}]*\nPermintaan perubahan repo dari *${userName}* telah disetujui. Agen sedang mengeksekusi instruksi...`
    });

    // 2. Beritahu Guest bahwa request disetujui dan sedang dieksekusi
    await sock.sendMessage(remoteJid, {
        text: `✅ *PERMINTAAN DISETUJUI OWNER*\n\nPermintaanmu (ID: *${id}*) telah disetujui oleh Owner.\nAgen sedang mulai memproses instruksi ini di sistem...`
    }, { quoted: originMsg });

    let typingInterval = null;

    try {
        await sock.sendPresenceUpdate("composing", remoteJid);
        typingInterval = setInterval(async () => {
            try {
                await sock.sendPresenceUpdate("composing", remoteJid);
            } catch (e) {}
        }, 3500);

        const onRealStepCallback = (stepText) => {
            // Background callback only, no WhatsApp messages
        };

        const result = await runAgyAgent(
            taskDir,
            commandType,
            textPrompt,
            mediaFiles,
            quotedText,
            remoteJid,
            false,
            userName,
            onRealStepCallback,
            true // isApproved = true
        );

        if (typingInterval) clearInterval(typingInterval);
        try {
            await sock.sendPresenceUpdate("paused", remoteJid);
        } catch (e) {}

        const cleanResponse = formatWhatsAppText(result.response) || "Instruksi repo telah selesai dijalankan.";

        if (result.outputMedia && fs.existsSync(result.outputMedia.path)) {
            const med = result.outputMedia;
            const fileBuffer = fs.readFileSync(med.path);
            const isLongCaption = cleanResponse.length > 1024;
            let captionText = cleanResponse;

            if (isLongCaption) {
                let previewCap = cleanResponse.substring(0, 350);
                const lastBreak = Math.max(previewCap.lastIndexOf("\n"), previewCap.lastIndexOf(". "));
                if (lastBreak > 80) previewCap = previewCap.substring(0, lastBreak + 1);
                captionText = `${previewCap.trim()}\n\n_(Penjelasan lengkap terlampir di bawah 👇)_`;
            }

            try {
                if (med.mediaType === "image") {
                    await sock.sendMessage(remoteJid, { image: fileBuffer, caption: captionText }, { quoted: originMsg });
                } else if (med.mediaType === "video") {
                    await sock.sendMessage(remoteJid, { video: fileBuffer, caption: captionText, mimetype: med.mime }, { quoted: originMsg });
                } else if (med.mediaType === "audio") {
                    await sock.sendMessage(remoteJid, { audio: fileBuffer, mimetype: med.mime, ptt: false }, { quoted: originMsg });
                } else {
                    await sock.sendMessage(remoteJid, { document: fileBuffer, fileName: med.file, mimetype: med.mime, caption: captionText }, { quoted: originMsg });
                }
            } catch (mediaErr) {
                console.error(`[EXEC APPROVED MEDIA ERR ${id}]`, mediaErr.message);
                try {
                    await new Promise(r => setTimeout(r, 1000));
                    await sock.sendMessage(remoteJid, { document: fileBuffer, fileName: med.file, mimetype: med.mime, caption: captionText }, { quoted: originMsg });
                } catch (retryErr) {
                    await sock.sendMessage(remoteJid, {
                        text: `${cleanResponse}\n\n⚠️ _File hasil (${med.file}) tersimpan aman di server:\`\n${med.path}\`_`
                    }, { quoted: originMsg });
                }
            }

            // Arsipkan file yang telah terkirim agar tidak terdeteksi ulang di percakapan berikutnya
            try {
                const sentPath = path.join(path.dirname(med.path), `.sent_${Date.now()}_${med.file}`);
                fs.renameSync(med.path, sentPath);
            } catch (_) {}

            if (isLongCaption || med.mediaType === "audio") {
                await sock.sendMessage(remoteJid, { text: cleanResponse }, { quoted: originMsg });
            }
        } else {
            await sock.sendMessage(remoteJid, { text: cleanResponse }, { quoted: originMsg });
        }

        // 3. Kirim Laporan hasil eksekusi ke WhatsApp Owner
        await sock.sendMessage(ownerJid, {
            text: `📋 *LAPORAN EKSEKUSI REPO SELESAI*\n\n• *ID Request* : *${id}*\n• *Pemohon*    : ${userName} (+${senderNum})\n• *Prompt*     :\n"${textPrompt}"\n\n*Hasil Tindakan Agen:*\n${cleanResponse}`
        });

    } catch (err) {
        console.error(`[EXEC APPROVED ERROR ${id}]`, err);
        if (typingInterval) clearInterval(typingInterval);
        try {
            await sock.sendPresenceUpdate("paused", remoteJid);
        } catch (e) {}

        const errMsg = `Terjadi kendala saat mengeksekusi instruksi: ${err.message}`;
        await sock.sendMessage(remoteJid, { text: errMsg }, { quoted: originMsg });

        await sock.sendMessage(ownerJid, {
            text: `❌ *Gagal Mengeksekusi [${id}]:* ${err.message}`
        });
    } finally {
        const sessKey = `${remoteJid}_${activeAccount}`;
        const isSessionTaskDir = chatSessions.has(sessKey) && chatSessions.get(sessKey)?.taskDir === taskDir;
        if (!isSessionTaskDir) {
            setTimeout(() => {
                try {
                    fs.rmSync(taskDir, { recursive: true, force: true });
                } catch (e) {}
            }, 30000);
        }
    }
}

/**
 * Inisialisasi Koneksi WhatsApp
 */
let isStarting = false;
let reconnectTimer = null;

function extractActualMessage(message) {
    if (!message) return null;
    let curr = message;
    while (
        curr.ephemeralMessage ||
        curr.viewOnceMessage ||
        curr.viewOnceMessageV2 ||
        curr.documentWithCaptionMessage
    ) {
        curr = (
            curr.ephemeralMessage ||
            curr.viewOnceMessage ||
            curr.viewOnceMessageV2 ||
            curr.documentWithCaptionMessage
        ).message;
    }
    return curr;
}

async function startBot() {
    if (isStarting) return;
    isStarting = true;

    if (currentSock) {
        try {
            currentSock.ev.removeAllListeners();
            currentSock.ws?.close();
            currentSock.end?.();
        } catch (_) {}
        currentSock = null;
    }

    const { state, saveCreds } = await useMultiFileAuthState("session_auth");
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1015901307] }));

    const sock = makeWASocket({
        version,
        logger: pino({ level: "silent" }),
        printQRInTerminal: false,
        auth: state,
        browser: ["Ubuntu", "Chrome", "20.0.04"],
        syncFullHistory: false,
        markOnlineOnConnect: true,
        generateHighQualityLinkPreview: true,
        getMessage: async (key) => undefined
    });
    currentSock = sock;
    isStarting = false;

    if (!sock.authState.creds.registered) {
        setTimeout(async () => {
            try {
                const cleanNumber = config.botNumber.replace(/[^0-9]/g, "");
                const code = await sock.requestPairingCode(cleanNumber);
                console.log("\n=================================");
                console.log(`🔑 PAIRING CODE: ${code}`);
                console.log("=================================\n");
            } catch (err) {
                console.error("Gagal mendapatkan pairing code:", err);
            }
        }, 3000);
    }

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === "close") {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log(`[WA] Koneksi terputus (status: ${statusCode}). Reconnecting: ${shouldReconnect}`);

            if (shouldReconnect) {
                if (reconnectTimer) clearTimeout(reconnectTimer);
                // Jika terkena status 403 (Rate Limit WhatsApp) atau 503 (Server Busy), beri jeda cooldown 15 detik
                const delayMs = (statusCode === 403 || statusCode === 503) ? 15000 : 4000;
                reconnectTimer = setTimeout(() => {
                    startBot();
                }, delayMs);
            } else {
                console.log("[WA] Sesi telah logout. Silakan scan/pairing ulang.");
            }
        } else if (connection === "open") {
            console.log("\n=======================================================");
            console.log("WHATSAPP AGENT BOT AKTIF & TERKONEKSI PENUH!");
            console.log("Nomor Bot :", config.botNumber);
            console.log("Owner     :", config.adminNumber);
            console.log("=======================================================\n");

            // Inisialisasi Penjadwal Laporan Harian Jam 04:00 WIB untuk Owner
            if (!isDailyScheduleStarted) {
                isDailyScheduleStarted = true;
                const ownerJid = `${config.adminNumber}@s.whatsapp.net`;
                initDailySchedule(() => currentSock, ownerJid);
            }
        }
    });

    sock.ev.on("messages.upsert", async (m) => {
        if (m.type !== "notify") return;
        if (!m.messages || !m.messages.length) return;

        const msg = m.messages[0];
        if (!msg || !msg.message) return;
        if (msg.key.fromMe) return;

        const remoteJid = msg.key.remoteJid;
        if (!remoteJid || remoteJid === "status@broadcast" || remoteJid.endsWith("@broadcast") || remoteJid.endsWith("@newsletter")) return;

        // Abaikan pesan yang lebih tua dari 2 menit (menghindari spam backlog reconnect)
        const rawTs = msg.messageTimestamp;
        const msgTime = (typeof rawTs === "number" ? rawTs : (rawTs?.low || Number(rawTs) || 0)) * 1000;
        if (msgTime && Date.now() - msgTime > 120000) return;

        const actualMessage = extractActualMessage(msg.message);
        if (!actualMessage) return;

        const isPrivate = remoteJid.endsWith("@s.whatsapp.net") || remoteJid.endsWith("@lid");
        const isGroup = remoteJid.endsWith("@g.us");
        // Keamanan: Hanya layani chat pribadi (1-on-1) atau grup WhatsApp. Tolak saluran, newsletter, broadcast, call, dll.
        if (!isPrivate && !isGroup) return;
        const senderJid = msg.key.participant || remoteJid;
        const senderNum = senderJid.replace(/[^0-9]/g, "");

        const adminNumClean = config.adminNumber.replace(/[^0-9]/g, "");
        const adminNumNo62 = adminNumClean.replace(/^62/, "");
        const adminLidClean = (config.adminLid || "").replace(/[^0-9]/g, "");

        const isOwner = Boolean(
            (senderNum && (senderNum === adminNumClean || senderNum.endsWith(adminNumNo62))) ||
            (adminLidClean && (senderNum.includes(adminLidClean) || senderJid.includes(adminLidClean)))
        );
        const pushName = msg.pushName || "Kawan";

        const isImage = Boolean(actualMessage.imageMessage);
        const isVideo = Boolean(actualMessage.videoMessage);
        const isAudio = Boolean(actualMessage.audioMessage);
        const isDocument = Boolean(actualMessage.documentMessage);
        const isMedia = isImage || isVideo || isAudio || isDocument;

        const caption = actualMessage.imageMessage?.caption ||
                        actualMessage.videoMessage?.caption ||
                        actualMessage.documentMessage?.caption || "";
        let textContent =
            actualMessage.conversation ||
            actualMessage.extendedTextMessage?.text ||
            caption || "";

        // Tangkap respon dari klik tombol interaktif WhatsApp (single_select / nativeFlow / list / buttons)
        const btnResponseJson = actualMessage.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
        if (btnResponseJson) {
            try {
                const parsedBtn = JSON.parse(btnResponseJson);
                const chosenId = parsedBtn.id || parsedBtn.rowId || parsedBtn.selectedId || parsedBtn.title;
                if (chosenId) {
                    textContent = chosenId;
                }
            } catch (_) {}
        } else {
            const fallbackBtnId = actualMessage.templateButtonReplyMessage?.selectedId ||
                                  actualMessage.buttonsResponseMessage?.selectedButtonId ||
                                  actualMessage.listResponseMessage?.singleSelectReply?.selectedRowId ||
                                  actualMessage.interactiveResponseMessage?.body?.text;
            if (fallbackBtnId) {
                textContent = fallbackBtnId;
            }
        }

        if (isImage) {
            try {
                const buffer = await downloadMediaMessage(
                    msg,
                    "buffer",
                    {},
                    { logger: pino({ level: "silent" }) }
                );
                addRecentImage(remoteJid, buffer);
            } catch (e) {}
        }

        const trimmed = (textContent || "").trim();
        const lower = trimmed.toLowerCase();

        if (trimmed) {
            console.log(`[WA MSG] from: ${remoteJid} (isOwner: ${isOwner}, isPrivate: ${isPrivate}) | text: "${trimmed.substring(0, 50)}"`);
        }

        // 0. FITUR .self: Mode Diam / Senyap Khusus Grup Tertentu (Khusus Owner)
        const isGroupMuted = isGroup && Array.isArray(botSettings.mutedGroups) && botSettings.mutedGroups.includes(remoteJid);

        if (isOwner && (/^\.(self|diam)(\s+|$)/i.test(trimmed) || /^(anda diam|kamu diam|bot diam|aku suruh kamu diam|suruh diam|diam kamu)$/i.test(trimmed) || /^(anda aktif|kamu aktif|bot aktif)$/i.test(trimmed))) {
            let selfArg = trimmed.replace(/^\.(self|diam)\s*/i, "").trim().toLowerCase();
            if (/^(anda diam|kamu diam|bot diam|aku suruh kamu diam|suruh diam|diam kamu)$/i.test(trimmed)) selfArg = "on";
            if (/^(anda aktif|kamu aktif|bot aktif)$/i.test(trimmed)) selfArg = "off";

            if (!selfArg || selfArg === "on" || selfArg === "diam" || selfArg === "mute" || selfArg === "kunci") {
                if (!isGroup) {
                    await sock.sendMessage(remoteJid, {
                        text: `ℹ️ *FITUR .self (MUTE PER-GRUP)*\n\nPerintah *.self on* digunakan langsung di dalam grup untuk mengunci bot agar diam hanya di grup tersebut, Tuan.\n\n• *.self list* : Lihat daftar grup yang di-mute\n• *.self off* : Aktifkan kembali respon bot di grup`
                    }, { quoted: msg });
                    return;
                }

                if (!Array.isArray(botSettings.mutedGroups)) botSettings.mutedGroups = [];
                if (!botSettings.mutedGroups.includes(remoteJid)) {
                    botSettings.mutedGroups.push(remoteJid);
                    saveBotSettings();
                }

                await sock.sendMessage(remoteJid, {
                    text: `🔇 *MODE SENYAP (.self) AKTIF!*\n\nBot sekarang dikunci dan diam HANYA di grup ini, Tuan.\nSemua instruksi, tag, dan respon di grup ini akan diabaikan sepenuhnya.\n\n_💡 Chat pribadi dan grup lain tetap beroperasi 100% normal._\n_Ketik *.self off* atau *anda aktif* kapan saja untuk mengaktifkan kembali bot di grup ini._`
                }, { quoted: msg });
                return;
            }

            if (selfArg === "off" || selfArg === "aktif" || selfArg === "buka" || selfArg === "unmute") {
                if (Array.isArray(botSettings.mutedGroups) && botSettings.mutedGroups.includes(remoteJid)) {
                    botSettings.mutedGroups = botSettings.mutedGroups.filter(jid => jid !== remoteJid);
                    saveBotSettings();
                    await sock.sendMessage(remoteJid, {
                        text: `🔊 *MODE SENYAP (.self) DINONAKTIFKAN!*\n\nBot telah kembali aktif dan siap melayani instruksi di grup ini, Tuan! 🚀`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `ℹ️ Bot saat ini memang sudah dalam keadaan *AKTIF* di grup/chat ini, Tuan.`
                    }, { quoted: msg });
                }
                return;
            }

            if (selfArg === "status" || selfArg === "list") {
                const totalMuted = Array.isArray(botSettings.mutedGroups) ? botSettings.mutedGroups.length : 0;
                let statusText = `📋 *STATUS FITUR .self:*\n\n`;
                statusText += `• Grup Ini: *${isGroupMuted ? "🔇 DIAM (MUTED)" : "🔊 AKTIF"}*\n`;
                statusText += `• Total Grup Di-Mute: *${totalMuted} grup*\n\n`;
                statusText += `_Gunakan *.self on* untuk membisukan atau *.self off* untuk mengaktifkan._`;
                await sock.sendMessage(remoteJid, { text: statusText }, { quoted: msg });
                return;
            }
        }

        // JIKA GRUP SEDANG DI-MUTE (.self), ABAIKAN SEMUA PESAN APAPUN
        if (isGroupMuted) {
            return;
        }

        // 0. KONTROL MODE AKSES BOT (.private / .public / .mode) - KHUSUS OWNER
        if (isOwner && (/^\.(private|public|mode)(\s+|$)/i.test(trimmed))) {
            const modeCmd = trimmed.replace(/^\./, "").trim().toLowerCase();

            if (modeCmd === "private" || modeCmd.startsWith("private ") || modeCmd === "mode private") {
                botSettings.isPrivateMode = true;
                saveBotSettings();
                await sock.sendMessage(remoteJid, {
                    text: `🔒 *MODE PRIVATE DIAKTIFKAN!*\n\nSeluruh menu dan fitur bot sekarang dikunci rapat, Tuan. Hanya Tuan yang dapat mengakses bot. Pengguna lain tidak akan bisa menggunakan menu maupun perintah apapun.\n\n_💡 Ketik *.public* kapan saja jika Tuan ingin membuka kembali akses untuk umum._`
                }, { quoted: msg });
                return;
            }

            if (modeCmd === "public" || modeCmd.startsWith("public ") || modeCmd === "mode public") {
                botSettings.isPrivateMode = false;
                saveBotSettings();
                await sock.sendMessage(remoteJid, {
                    text: `🌐 *MODE PUBLIK DIAKTIFKAN!*\n\nBot kini kembali dibuka untuk publik, Tuan. Pengguna umum/tamu dapat mengakses menu dan fitur publik yang diizinkan.\n\n_💡 Ketik *.private* kapan saja untuk mengunci kembali seluruh akses hanya untuk Tuan._`
                }, { quoted: msg });
                return;
            }

            if (modeCmd === "mode" || modeCmd.startsWith("mode status")) {
                const curMode = botSettings.isPrivateMode ? "🔒 PRIVATE (Khusus Tuan Rahmat)" : "🌐 PUBLIK (Terbuka untuk Umum)";
                await sock.sendMessage(remoteJid, {
                    text: `ℹ️ *STATUS MODE AKSES BOT*\n\n• Mode Saat Ini: *${curMode}*\n• Akses Pengguna: *Owner (Super-Admin)*\n\n_Perintah kontrol:_\n• *.private* : Kunci seluruh menu & fitur hanya untuk Tuan\n• *.public* : Buka menu publik untuk pengguna umum`
                }, { quoted: msg });
                return;
            }
        }

        // 0. KONTROL IZIN AKSES FITUR PENGGUNA (.izinkan / .cabut / .listakses) - KHUSUS OWNER
        if (isOwner && (/^\.(izinkan|allow|grant|cabut|revoke|listakses|akseslist)(\s+|$)/i.test(trimmed))) {
            const parts = trimmed.trim().split(/\s+/);
            const action = parts[0].replace(/^\./, "").toLowerCase();

            if (action === "listakses" || action === "akseslist") {
                const list = userManager.listFeatureUsers();
                if (list.length === 0) {
                    await sock.sendMessage(remoteJid, {
                        text: `📋 *DAFTAR IZIN AKSES FITUR KHUSUS*\n\nBelum ada pengguna tamu yang diberikan akses fitur khusus, Tuan.`
                    }, { quoted: msg });
                } else {
                    let text = `📋 *DAFTAR IZIN AKSES FITUR KHUSUS*\n\n`;
                    list.forEach((u, i) => {
                        text += `${i + 1}. *${u.name}* (\`${u.jid}\`)\n   👉 Fitur: *${u.allowedFeatures.join(", ")}*\n`;
                    });
                    text += `\n_💡 Gunakan *.izinkan <user> <fitur>* atau *.cabut <user> <fitur>*_`;
                    await sock.sendMessage(remoteJid, { text }, { quoted: msg });
                }
                return;
            }

            if (action === "izinkan" || action === "allow" || action === "grant") {
                const targetUser = parts[1];
                const targetFeature = parts[2] || "swhd";
                if (!targetUser) {
                    await sock.sendMessage(remoteJid, {
                        text: `⚠️ *Format Perintah Salah*\n\nContoh penggunaan:\n• *.izinkan elainacloud swhd*\n• *.izinkan 6283180621422 swhd*`
                    }, { quoted: msg });
                    return;
                }
                const res = userManager.grantFeatureAccess(targetUser, targetFeature);
                if (res.success) {
                    await sock.sendMessage(remoteJid, {
                        text: `✅ *IZIN AKSES BERHASIL DIBERIKAN*\n\nPengguna *${targetUser}* sekarang telah diizinkan untuk mengakses fitur *${targetFeature.toUpperCase()}*!`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *GAGAL:* ${res.message}`
                    }, { quoted: msg });
                }
                return;
            }

            if (action === "cabut" || action === "revoke") {
                const targetUser = parts[1];
                const targetFeature = parts[2] || "swhd";
                if (!targetUser) {
                    await sock.sendMessage(remoteJid, {
                        text: `⚠️ *Format Perintah Salah*\n\nContoh penggunaan:\n• *.cabut elainacloud swhd*`
                    }, { quoted: msg });
                    return;
                }
                const res = userManager.revokeFeatureAccess(targetUser, targetFeature);
                if (res.success) {
                    await sock.sendMessage(remoteJid, {
                        text: `✅ *IZIN AKSES DICABUT*\n\nAkses fitur *${targetFeature.toUpperCase()}* untuk *${targetUser}* telah dicabut.`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *GAGAL:* ${res.message}`
                    }, { quoted: msg });
                }
                return;
            }
        }

        // 0. GLOBAL PRIVATE MODE LOCKDOWN: JIKA PRIVATE MODE AKTIF & PENGGUNA BUKAN OWNER, TOLAK SEMUA INTERAKSI
        if (!isOwner && botSettings.isPrivateMode) {
            // Pengecualian: Pengguna tamu yang memiliki izin khusus untuk fitur tertentu (misal: .swhd / .hdstatus)
            const isHdStatusIntent = lower.startsWith(".hdstatus") || lower.startsWith(".clearstatus") || lower.startsWith(".purestatus") || lower.startsWith(".swhd");
            const hasSwhdAccess = isHdStatusIntent && userManager.canUserAccess(senderNum, "swhd");

            if (!hasSwhdAccess) {
                // Di Mode Private: Diam total (silent drop). Jangan menanggapi siapapun yang trigger bot selain Owner.
                return;
            }
        }

        // 0. OWNER COMMANDS: APPROVAL SISTEM PERUBAHAN REPO (.acc, .tolak, .pending)
        if (isOwner) {
            const contextInfo = msg.message?.extendedTextMessage?.contextInfo || msg.message?.imageMessage?.contextInfo;
            const quotedMsg = contextInfo?.quotedMessage;
            const quotedText = quotedMsg?.conversation || quotedMsg?.extendedTextMessage?.text || quotedMsg?.imageMessage?.caption || "";
            let matchedReqId = null;

            if (quotedText) {
                const reqMatch = quotedText.match(/REQ-\d+/i);
                if (reqMatch) {
                    matchedReqId = reqMatch[0].toUpperCase();
                }
            }

            // Command .acc / .approve / .setuju (dengan batasan boundary agar .accounts tidak salah trigger)
            if (/^\.(acc|approve|setuju)(\s+|$)/i.test(trimmed) ||
                (matchedReqId && /^(acc|\.acc|setuju|\.setuju|approve|\.approve|ya|yes|ok|oke)$/i.test(trimmed))) {
                
                const idFromArg = trimmed.replace(/^\.(acc|approve|setuju)\s*/i, "").trim().toUpperCase();
                const targetId = idFromArg || matchedReqId;

                if (!targetId) {
                    await sock.sendMessage(remoteJid, {
                        text: `*Format Salah*\n\nContoh:\n*.acc REQ-1234*\natau reply pesan permintaan dengan *.acc*`
                    }, { quoted: msg });
                    return;
                }

                const pending = pendingApprovals.get(targetId);
                if (!pending) {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ Request ID *${targetId}* tidak ditemukan atau sudah diproses sebelumnya.`
                    }, { quoted: msg });
                    return;
                }

                pendingApprovals.delete(targetId);
                savePendingApprovals();
                await executeApprovedRequest(sock, pending);
                return;
            }

            // Command .tolak / .reject
            if (/^\.(tolak|reject)(\s+|$)/i.test(trimmed) ||
                (matchedReqId && /^(tolak|\.tolak|reject|\.reject|no|tidak|jangan)$/i.test(trimmed))) {
                
                const idFromArg = trimmed.replace(/^\.(tolak|reject)\s*/i, "").trim().toUpperCase();
                const targetId = idFromArg || matchedReqId;

                if (!targetId) {
                    await sock.sendMessage(remoteJid, {
                        text: `*Format Salah*\n\nContoh:\n*.tolak REQ-1234*\natau reply pesan permintaan dengan *.tolak*`
                    }, { quoted: msg });
                    return;
                }

                const pending = pendingApprovals.get(targetId);
                if (!pending) {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ Request ID *${targetId}* tidak ditemukan atau sudah diproses sebelumnya.`
                    }, { quoted: msg });
                    return;
                }

                pendingApprovals.delete(targetId);
                savePendingApprovals();

                // Notif Owner
                await sock.sendMessage(remoteJid, {
                    text: `❌ Request *${targetId}* dari ${pending.userName} berhasil ditolak.`
                }, { quoted: msg });

                // Notif Guest
                await sock.sendMessage(pending.remoteJid, {
                    text: `❌ *PERMINTAAN DITOLAK*\n\nMaaf ${pending.userName}, permintaanmu (ID: *${targetId}*) untuk mengubah repositori/kode sistem tidak disetujui oleh Owner.`
                }, { quoted: pending.originMsg });

                // Bersihkan taskDir
                setTimeout(() => {
                    try {
                        fs.rmSync(pending.taskDir, { recursive: true, force: true });
                    } catch (e) {}
                }, 5000);

                return;
            }

            // Command .pending / .listacc
            if (lower === ".pending" || lower === ".listacc" || lower === ".approval" || lower === ".approvals") {
                if (pendingApprovals.size === 0) {
                    await sock.sendMessage(remoteJid, {
                        text: `Tidak ada permintaan perubahan repo yang menunggu persetujuan, Tuan.`
                    }, { quoted: msg });
                    return;
                }

                let listText = `📋 *DAFTAR PERMINTAAN MENUNGGU PERSETUJUAN (${pendingApprovals.size})*\n\n`;
                for (const [id, req] of pendingApprovals.entries()) {
                    listText += `• *${id}* | ${req.userName} (+${req.senderNum})\n`;
                    listText += `  Prompt: "${req.textPrompt.substring(0, 80)}${req.textPrompt.length > 80 ? "..." : ""}"\n`;
                    listText += `  Aksi: Balas *.acc ${id}* atau *.tolak ${id}*\n\n`;
                }
                await sock.sendMessage(remoteJid, { text: listText.trim() }, { quoted: msg });
                return;
            }

            // Command .model / .models (Switch Engine AI Khusus Owner)
            if (lower.startsWith(".model")) {
                const query = trimmed.replace(/^\.models?\s*/i, "").trim().toLowerCase();
                const currentAccount = agyAccountManager.getAccountForChat(remoteJid);
                const availableModels = agyAccountManager.getAvailableModels(currentAccount);

                // 1. Tampilkan status model jika tanpa parameter
                if (!query) {
                    const currentObj = availableModels.find(m => m.id === botSettings.currentModel) || {
                        num: "-",
                        id: botSettings.currentModel,
                        name: botSettings.currentModel
                    };
                    let modelListText = `🤖 *PENGATURAN ENGINE MODEL AI*\n\n`;
                    modelListText += `🟢 *Status Saat Ini:* *${currentObj.name}*\n`;
                    modelListText += `• ID Sistem: \`${botSettings.currentModel}\`\n`;
                    modelListText += `• Akun Aktif: *${currentAccount}*\n\n`;
                    modelListText += `━━━━━━━━━━━━━━━━━━━━━\n`;
                    modelListText += `*Daftar Model Tersedia:* (Sesuai Akun *${currentAccount}*)\n`;

                    availableModels.forEach((m) => {
                        const isCurrent = m.id === botSettings.currentModel;
                        modelListText += `> ${m.num}. ${isCurrent ? "👉 " : ""}*${m.name}*\n`;
                    });

                    modelListText += `\n*Cara Mengganti:*\n`;
                    modelListText += `Ketik *.model <nomor/nama>*\nContoh: *.model 1* atau *.model argon*`;

                    await sock.sendMessage(remoteJid, { text: modelListText }, { quoted: msg });
                    return;
                }

                // 2. Pencocokan nomor atau kata kunci model
                let matchedModel = availableModels.find(m => m.num === query);
                if (!matchedModel) {
                    matchedModel = availableModels.find(m => 
                        m.id.toLowerCase().includes(query) || 
                        m.name.toLowerCase().includes(query)
                    );
                }

                if (!matchedModel) {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ Model "*${query}*" tidak tersedia pada akun *${currentAccount}*.\nKetik *.model* untuk melihat nomor dan daftar model yang didukung akun ini.`
                    }, { quoted: msg });
                    return;
                }

                // Simpan perubahan model
                botSettings.currentModel = matchedModel.id;
                saveBotSettings();

                await sock.sendMessage(remoteJid, {
                    text: `✅ *MODEL BERHASIL DIUBAH!*\n\n• *Model Aktif* : *${matchedModel.name}*\n• *ID Engine*   : \`${matchedModel.id}\`\n• *Akun*        : *${currentAccount}*\n\nSemua instruksi *.ai*, *.agen*, dan pengolahan media berikutnya otomatis ditenagai oleh model ini, Tuan! 🚀`
                }, { quoted: msg });
                return;
            }

            // Command .kuota / .quota / .token (Monitoring Kuota & Token Antigravity)
            if (lower === ".kuota" || lower === ".quota" || lower === ".token" || lower === "kuota" || lower === "quota" || lower === "cek kuota" || lower.startsWith(".kuota ") || lower.startsWith(".quota ") || lower.startsWith(".token ")) {
                const targetArg = trimmed.replace(/^(\.kuota|\.quota|\.token|kuota|quota|cek\s+kuota)\s*/i, "").trim();

                try {
                    await sock.sendPresenceUpdate("composing", remoteJid);
                } catch (_) {}

                if (targetArg.toLowerCase() === "all" || targetArg.toLowerCase() === "semua") {
                    const { accounts } = agyAccountManager.listAccounts();
                    if (!accounts || accounts.length === 0) {
                        await sock.sendMessage(remoteJid, {
                            text: `⚠️ Belum ada akun terdaftar untuk dicek kuotanya.`
                        }, { quoted: msg });
                        return;
                    }

                    let combinedText = `📊 *KUOTA & TOKEN SEMUA AKUN AGY*\n\n`;
                    for (const acc of accounts) {
                        const qRes = await agyAccountManager.getQuotaSummary(acc.name);
                        combinedText += `👤 *Akun:* *${acc.name}* (\`${acc.maskedEmail}\`)\n`;
                        if (qRes.success && qRes.text) {
                            const lines = qRes.text.split("\n").filter(l => l.startsWith("•"));
                            combinedText += lines.join("\n") + "\n\n";
                        } else {
                            combinedText += `• _Gagal mengambil data kuota_\n\n`;
                        }
                    }
                    await sock.sendMessage(remoteJid, { text: combinedText.trim() }, { quoted: msg });
                    return;
                }

                let targetAccount = null;
                if (targetArg) {
                    targetAccount = targetArg;
                } else {
                    targetAccount = agyAccountManager.getAccountForChat(remoteJid);
                }

                const res = await agyAccountManager.getQuotaSummary(targetAccount);
                if (res.success) {
                    await sock.sendMessage(remoteJid, { text: res.text }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *GAGAL MENGAMBIL KUOTA AGY*\n\n${res.error || "Gagal menghubungi engine Antigravity."}\n\nPastikan akun terhubung dan coba lagi dalam beberapa saat.`
                    }, { quoted: msg });
                }
                return;
            }

            // Command .akun / .agy / .accounts (Manajemen Akun Antigravity CLI Khusus Owner)
            if (lower === ".akun" || lower === "/akun" || lower === ".agy" || lower === ".accounts" || lower === "akun" || lower === "list akun" || lower === "daftar akun") {
                const { accounts, activeMaskedEmail } = agyAccountManager.listAccounts();
                let text = `🔐 *MANAJEMEN AKUN ANTIGRAVITY (AGY)*\n\n`;
                text += `🟢 *Akun Aktif Saat Ini:*\n👉 \`${activeMaskedEmail || "Belum ada"}\`\n\n`;
                text += `━━━━━━━━━━━━━━━━━━━━━\n`;
                text += `*Daftar Akun Tersimpan:*\n`;

                if (accounts.length === 0) {
                    text += `_Belum ada profil akun tersimpan._\n`;
                } else {
                    accounts.forEach((acc) => {
                        const mark = acc.isActive ? "👉 " : "   ";
                        text += `> ${acc.index}. ${mark}*${acc.name}*\n   _${acc.maskedEmail}_\n`;
                    });
                }

                text += `\n*Aksi & Manajemen Akun:*\n`;
                text += `• Cek Kuota & Limit: *.kuota* (atau *.kuota all*)\n`;
                text += `• Switch Akun: *.switch <nomor/nama>*\n`;
                text += `• Tambah Akun Baru: *.tambahakun <nama> <json>* atau kirim file token dengan caption *.tambahakun <nama>*\n`;
                text += `• Simpan Akun Aktif: *.saveakun <nama>*\n`;
                text += `• Hapus Akun: *.hapusakun <nomor/nama>*\n`;

                await sock.sendMessage(remoteJid, { text }, { quoted: msg });
                return;
            }

            // Command .switch / .switch-agy <nomor/nama>
            if (lower.startsWith(".switch") || lower.startsWith("/switch") || lower.startsWith("switch ") || lower.startsWith("switch akun") || lower.startsWith("ganti akun") || lower === "switch") {
                const target = trimmed.replace(/^(\.switch(-agy)?|\/switch|switch\s+akun|ganti\s+akun|switch)\s*/i, "").trim();
                if (!target) {
                    const { accounts } = agyAccountManager.listAccounts();
                    let text = `ℹ️ *PILIH AKUN UNTUK DI-SWITCH:*\n\n`;
                    accounts.forEach((acc) => {
                        const isRunning = activeAccountProcesses.has(acc.name);
                        const runTag = isRunning ? " 🚀 [PROJEK BERJALAN]" : "";
                        const mark = acc.isActive ? "👉 [AKTIF] " : "";
                        text += `> ${acc.index}. ${mark}*${acc.name}* (${acc.maskedEmail})${runTag}\n`;
                    });
                    text += `\nKetik: *.switch <nomor/nama>*\nContoh: *.switch 2*`;
                    await sock.sendMessage(remoteJid, { text }, { quoted: msg });
                    return;
                }

                const res = agyAccountManager.switchAccount(target, remoteJid);
                if (res.success) {
                    const masked = res.account.maskedEmail || agyAccountManager.maskEmail(res.account.email);
                    const runningAccounts = [...activeAccountProcesses.keys()].filter(k => k !== res.account.name);
                    let multiNote = "";
                    if (runningAccounts.length > 0) {
                        multiNote = `\n\n⚡ *MULTI-PROJEK PARALEL AKTIF!*\nProjek pada akun *${runningAccounts.join(", ")}* tetap berjalan lancar di background tanpa terganggu!\nPerintah baru di obrolan ini langsung diproses di akun *${res.account.name}* secara paralel! 🚀`;
                    } else {
                        multiNote = `\n\nSemua perintah AI berikutnya otomatis menggunakan kuota akun *${res.account.name}* ini, Tuan! 🚀`;
                    }

                    await sock.sendMessage(remoteJid, {
                        text: `✅ *SWITCH AKUN AGY BERHASIL!*\n\n• *Nama Profil* : *${res.account.name}*\n• *Email Akun*  : \`${masked}\`${multiNote}`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *GAGAL SWITCH AKUN*\n\n${res.error}\n\nKetik *.akun* untuk melihat daftar nomor & akun yang tersedia.`
                    }, { quoted: msg });
                }
                return;
            }

            // Command .saveakun <nama>
            if (lower.startsWith(".saveakun")) {
                const profileName = trimmed.replace(/^\.saveakun\s*/i, "").trim();
                if (!profileName) {
                    await sock.sendMessage(remoteJid, {
                        text: `⚠️ *Format Salah*\n\nContoh:\n*.saveakun akun2* atau *.saveakun cadangan*`
                    }, { quoted: msg });
                    return;
                }

                const res = agyAccountManager.saveCurrentAs(profileName);
                if (res.success) {
                    const info = agyAccountManager.getActiveAccountInfo();
                    const masked = info ? agyAccountManager.maskEmail(info.email) : "Unknown";
                    await sock.sendMessage(remoteJid, {
                        text: `✅ *AKUN BERHASIL DISIMPAN!*\n\n• *Nama Profil* : *${profileName}*\n• *Email Akun*  : \`${masked}\`\n• *File*        : \`${res.file}\`\n\nSekarang kamu bisa switch ke profil ini kapan saja dengan ketik: *.switch ${profileName}*`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *Gagal Menyimpan Akun:*\n${res.error}`
                    }, { quoted: msg });
                }
                return;
            }

            // Command .login / .linklogin <nama_akun>
            if (/^(\.(login|linklogin))(\s+|$)/i.test(trimmed)) {
                const targetName = trimmed.replace(/^\.(login|linklogin)\s*/i, "").trim() || `akun_${Date.now()}`;
                const loginData = agyAccountManager.generateLoginUrl(targetName);

                let reply = `🔗 *LINK LOGIN AKUN ANTIGRAVITY (AGY)*\n\n`;
                reply += `• *Nama Profil Akun:* *${loginData.profileName}*\n\n`;
                reply += `*Langkah Login:* \n`;
                reply += `1. Klik dan buka tautan login Google berikut di browser HP / PC Tuan:\n\n`;
                reply += `${loginData.authUrl}\n\n`;
                reply += `2. Login akun Google yang diinginkan & klik *Lanjutkan / Izinkan*.\n`;
                reply += `3. Setelah login, browser akan dialihkan ke halaman callback (layar mungkin menampilkan *"Tidak dapat tersambung ke localhost"* atau menampilkan kode di URL address bar).\n`;
                reply += `4. Cukup *Copy (Salin)* seluruh isi teks di *Address Bar* browser Tuan, lalu balas pesan ini dengan ketik:\n`;
                reply += `👉 *.code <paste_link_atau_kode_disini>*\n\n`;
                reply += `_Contoh: .code http://localhost:54321/auth/callback?code=4/0AVMBX..._`;

                await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
                return;
            }

            // Command .code / .authcode <code>
            if (/^(\.(code|authcode))(\s+|$)/i.test(trimmed)) {
                const codeInput = trimmed.replace(/^\.(code|authcode)\s*/i, "").trim();
                if (!codeInput) {
                    await sock.sendMessage(remoteJid, {
                        text: `⚠️ *Kode Tidak Ditemukan*\n\nKetik: *.code <kode_atau_link_redirect>*\n_Contoh: .code 4/0AVMBX8_..._\natau paste seluruh URL address bar setelah login.`
                    }, { quoted: msg });
                    return;
                }

                try {
                    await sock.sendMessage(remoteJid, {
                        react: { text: "⏳", key: msg.key }
                    });
                } catch (_) {}

                const res = await agyAccountManager.exchangeCodeForToken(codeInput);
                if (res.success) {
                    try {
                        await sock.sendMessage(remoteJid, {
                            react: { text: "✅", key: msg.key }
                        });
                    } catch (_) {}
                    await sock.sendMessage(remoteJid, {
                        text: `✅ *LOGIN & TAMBAH AKUN BERHASIL!*\n\n• *Nama Profil* : *${res.name}*\n• *Email Akun*  : \`${res.maskedEmail}\`\n• *File Tersimpan* : \`${res.file}\`\n\nAkun ini telah otomatis diaktifkan untuk perintah AI berikutnya, Tuan! 🚀`
                    }, { quoted: msg });
                } else {
                    try {
                        await sock.sendMessage(remoteJid, {
                            react: { text: "❌", key: msg.key }
                        });
                    } catch (_) {}
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *Gagal Menyelesaikan Login*\n\n${res.error}\n\n_Pastikan kode belum pernah dipakai atau ambil link baru dengan ketik: .login <nama>_`
                    }, { quoted: msg });
                }
                return;
            }

            // Command .tambahakun / .addakun <nama> [json] (Bisa teks atau via kirim file dokumen .json)
            if (lower.startsWith(".tambahakun") || lower.startsWith(".addakun") || lower.startsWith("tambah akun") || lower.startsWith("tambahakun")) {
                const restText = trimmed.replace(/^(\.tambahakun|\.addakun|tambah\s+akun|tambahakun)\s*/i, "").trim();

                // 1. Cek apakah ada file dokumen yang dilampirkan
                if (isDocument) {
                    try {
                        const docBuffer = await downloadMediaMessage(
                            msg,
                            "buffer",
                            {},
                            { logger: pino({ level: "silent" }) }
                        );
                        const fileContent = docBuffer.toString("utf-8");
                        let profileName = restText.split(/\s+/)[0] || "";
                        if (!profileName) {
                            const fileName = msg.message?.documentMessage?.fileName || "akun_baru";
                            profileName = fileName.replace(/\.[^/.]+$/, "");
                        }

                        const res = agyAccountManager.addAccountFromJson(profileName, fileContent);
                        if (res.success) {
                            await sock.sendMessage(remoteJid, {
                                text: `✅ *AKUN AGY BERHASIL DITAMBAHKAN DARI FILE!*\n\n• *Nama Profil* : *${res.name}*\n• *Email Akun*  : \`${res.maskedEmail}\`\n• *File Tersimpan* : \`${res.file}\`\n\nKetik: *.switch ${res.name}* untuk langsung mengaktifkan akun ini, Tuan! 🚀`
                            }, { quoted: msg });
                        } else {
                            await sock.sendMessage(remoteJid, {
                                text: `❌ *Gagal Menambah Akun:*\n${res.error}`
                            }, { quoted: msg });
                        }
                        return;
                    } catch (docErr) {
                        await sock.sendMessage(remoteJid, {
                            text: `❌ Gagal membaca file dokumen: ${docErr.message}`
                        }, { quoted: msg });
                        return;
                    }
                }

                // 2. Jika tanpa file: cek apakah ada nama dan JSON teks
                const firstSpaceIndex = restText.indexOf(" ");
                let profileName = "";
                let jsonContent = "";

                if (firstSpaceIndex !== -1) {
                    profileName = restText.substring(0, firstSpaceIndex).trim();
                    jsonContent = restText.substring(firstSpaceIndex + 1).trim();
                } else if (restText) {
                    if (!restText.startsWith("{")) {
                        profileName = restText;
                    } else {
                        profileName = "akun_" + Date.now();
                        jsonContent = restText;
                    }
                }

                // Jika ada JSON content
                if (jsonContent && jsonContent.includes("{")) {
                    const res = agyAccountManager.addAccountFromJson(profileName, jsonContent);
                    if (res.success) {
                        await sock.sendMessage(remoteJid, {
                            text: `✅ *AKUN AGY BERHASIL DITAMBAHKAN!*\n\n• *Nama Profil* : *${res.name}*\n• *Email Akun*  : \`${res.maskedEmail}\`\n• *File Profil* : \`${res.file}\`\n\nKetik: *.switch ${res.name}* untuk langsung mengaktifkannya! 🚀`
                        }, { quoted: msg });
                    } else {
                        await sock.sendMessage(remoteJid, {
                            text: `❌ *Gagal Menambah Akun:*\n${res.error}`
                        }, { quoted: msg });
                    }
                    return;
                }

                // Jika user hanya ketik .tambahakun tanpa JSON:
                let guide = `➕ *PANDUAN MENAMBAHKAN AKUN ANTIGRAVITY (AGY)*\n\n`;
                guide += `Kamu bisa menambahkan akun baru ke bot dengan 3 cara mudah:\n\n`;
                guide += `1️⃣ *Kirim File Token (Paling Praktis):*\n`;
                guide += `Kirim file token (\`antigravity-oauth-token\` atau file \`.json\`) sebagai dokumen ke chat ini, lalu beri caption:\n`;
                guide += `👉 *.tambahakun <nama_akun>*\n_Contoh caption: .tambahakun akun3_\n\n`;
                guide += `2️⃣ *Paste Teks JSON Token:*\n`;
                guide += `Ketik perintah beserta data JSON token:\n`;
                guide += `👉 *.tambahakun <nama> {"token": ...}*\n\n`;
                guide += `3️⃣ *Simpan Akun yang Baru Login di VPS:*\n`;
                guide += `Jika kamu baru saja login \`agy\` di terminal VPS, simpan token aktif saat ini:\n`;
                guide += `👉 *.saveakun <nama>*\n_Contoh: .saveakun akun_pro_\n\n`;
                guide += `━━━━━━━━━━━━━━━━━━━━━\n`;
                guide += `_Semua token tersimpan aman dengan izin 0600 di VPS, dan email akun otomatis disensor._`;

                await sock.sendMessage(remoteJid, { text: guide }, { quoted: msg });
                return;
            }

            // Command .hapusakun / .delakun <nomor/nama>
            if (lower.startsWith(".hapusakun") || lower.startsWith(".delakun") || lower.startsWith("hapus akun")) {
                const target = trimmed.replace(/^(\.hapusakun|\.delakun|hapus\s+akun)\s*/i, "").trim();
                if (!target) {
                    await sock.sendMessage(remoteJid, {
                        text: `⚠️ *Format Salah*\n\nContoh:\n*.hapusakun 3* atau *.hapusakun akun_lama*\n\nKetik *.akun* untuk melihat nomor dan nama akun tersimpan.`
                    }, { quoted: msg });
                    return;
                }

                const res = agyAccountManager.deleteAccount(target);
                if (res.success) {
                    await sock.sendMessage(remoteJid, {
                        text: `🗑️ *AKUN BERHASIL DIHAPUS*\n\nProfil *${res.account.name}* (${res.account.maskedEmail}) telah dihapus dari daftar akun tersimpan.`
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(remoteJid, {
                        text: `❌ *Gagal Menghapus Akun:*\n${res.error}`
                    }, { quoted: msg });
                }
                return;
            }
        }

        const guestUser = !isOwner ? getUser(senderNum) : null;

        // Command .projects / .projek / .aktif (Monitor Multi-Projek Paralel)
        if (lower === ".projects" || lower === ".projek" || lower === ".aktif" || lower === "projek" || lower === "projects" || lower === "cek projek" || lower === ".project") {
            if (activeProjects.size === 0) {
                const { accounts } = agyAccountManager.listAccounts();
                const activeAcc = agyAccountManager.getActiveAccountName();
                let txt = `📋 *MONITOR MULTI-PROJEK AKTIF*\n\n`;
                txt += `_Saat ini tidak ada projek yang sedang berjalan di background._\n\n`;
                txt += `🟢 *Akun Aktif Default:* *${activeAcc}*\n`;
                txt += `• Total Akun Terdaftar: *${accounts.length} akun*\n\n`;
                txt += `💡 *Fitur Multi-Projek:* ${isOwner ? "Tuan" : "Kamu"} bisa menjalankan banyak projek sekaligus di berbagai akun secara bersamaan tanpa saling menunggu!`;
                await sock.sendMessage(remoteJid, { text: txt }, { quoted: msg });
                return;
            }

            let txt = `📋 *MONITOR MULTI-PROJEK AKTIF (${activeProjects.size} Berjalan Paralel)*\n\n`;
            let idx = 1;
            for (const [tId, p] of activeProjects.entries()) {
                const elapsedSec = Math.floor((Date.now() - p.startTime) / 1000);
                const m = Math.floor(elapsedSec / 60);
                const s = elapsedSec % 60;
                const durStr = m > 0 ? `${m}m ${s}s` : `${s}s`;
                const promptSnippet = p.promptText ? p.promptText.replace(/\n/g, " ").substring(0, 50) + "..." : "(Media task)";

                txt += `*${idx}. Akun: ${p.accountName}* 🚀\n`;
                txt += `• Status  : *${p.currentStep || "Memproses..."}*\n`;
                txt += `• Durasi  : ${durStr}\n`;
                txt += `• Perintah: "${promptSnippet}"\n`;
                txt += `• Hentikan: *.stop ${p.accountName}*\n\n`;
                idx++;
            }

            txt += `━━━━━━━━━━━━━━━━━━━━━\n`;
            txt += `_💡 Ketik *.switch <nama_akun>* untuk langsung menjalankan projek lain secara paralel!_`;
            await sock.sendMessage(remoteJid, { text: txt }, { quoted: msg });
            return;
        }

        // STOP / RESET KONTEKS & ABORT PROSES BERJALAN (.stop, .reset, .clear, .new, .batal)
        if (lower.startsWith(".stop") || lower.startsWith(".reset") || lower.startsWith(".clear") || lower.startsWith(".new") || lower.startsWith(".batal") || lower === "stop" || lower === "batal") {
            const stopTarget = trimmed.replace(/^(\.stop|\.reset|\.clear|\.new|\.batal|stop|batal)\s*/i, "").trim().toLowerCase();
            let stoppedCount = 0;
            let stoppedNames = [];

            if (stopTarget === "all" || stopTarget === "semua") {
                // Hentikan SEMUA projek di semua akun
                for (const [tId, p] of activeProjects.entries()) {
                    if (p.childProcess) {
                        try { p.childProcess.kill("SIGTERM"); } catch (_) {}
                    }
                    stoppedNames.push(p.accountName);
                    stoppedCount++;
                }
                activeProjects.clear();
                accountActiveTasks.clear();
                activeAccountProcesses.clear();
                activeProcesses.clear();
                taskQueues.clear();
            } else if (stopTarget) {
                // Hentikan projek spesifik pada akun tertentu
                for (const [tId, p] of activeProjects.entries()) {
                    if (p.accountName.toLowerCase() === stopTarget) {
                        if (p.childProcess) {
                            try { p.childProcess.kill("SIGTERM"); } catch (_) {}
                        }
                        stoppedNames.push(p.accountName);
                        stoppedCount++;
                        activeProjects.delete(tId);
                        untrackAccountTask(p.accountName, tId);
                    }
                }
                if (taskQueues.has(stopTarget)) {
                    taskQueues.delete(stopTarget);
                }
            } else {
                // Hentikan projek di akun obrolan saat ini
                const curAccount = agyAccountManager.getAccountForChat(remoteJid);
                for (const [tId, p] of activeProjects.entries()) {
                    if (p.accountName === curAccount || p.chatId === remoteJid) {
                        if (p.childProcess) {
                            try { p.childProcess.kill("SIGTERM"); } catch (_) {}
                        }
                        stoppedNames.push(p.accountName);
                        stoppedCount++;
                        activeProjects.delete(tId);
                        untrackAccountTask(p.accountName, tId);
                    }
                }
                if (taskQueues.has(curAccount)) {
                    taskQueues.delete(curAccount);
                }
            }

            // Batalkan buffer chat jika ada
            const stopBufKey = `${remoteJid}_${isOwner ? "owner" : senderNum}`;
            if (userBuffers.has(stopBufKey)) {
                const s = userBuffers.get(stopBufKey);
                if (s && s.timer) clearTimeout(s.timer);
                userBuffers.delete(stopBufKey);
            }
            if (userBuffers.has(remoteJid)) {
                const s = userBuffers.get(remoteJid);
                if (s && s.timer) clearTimeout(s.timer);
                userBuffers.delete(remoteJid);
            }

            // Reset continuation sesi & hapus context
            const activeAcc = agyAccountManager.getAccountForChat(remoteJid);
            const resetName = isOwner ? "Tuan" : (guestUser ? guestUser.name : pushName);
            const userSessKey = buildSessionKey(remoteJid, activeAcc, isOwner, resetName);
            const hadSession = chatSessions.has(userSessKey) || chatSessions.has(`${remoteJid}_${activeAcc}`) || chatSessions.has(remoteJid);
            const sessObj = chatSessions.get(userSessKey) || chatSessions.get(`${remoteJid}_${activeAcc}`);
            if (sessObj && sessObj.taskDir && fs.existsSync(sessObj.taskDir)) {
                try { fs.rmSync(sessObj.taskDir, { recursive: true, force: true }); } catch (_) {}
            }
            chatSessions.delete(userSessKey);
            chatSessions.delete(`${remoteJid}_${activeAcc}`);
            chatSessions.delete(remoteJid);
            recentChatImages.delete(remoteJid);
            isProcessing.set(remoteJid, false);

            let replyText = "";
            if (stoppedCount > 0) {
                replyText = `🛑 *PROJEK DIHENTIKAN*\n\nTugas pada akun: *${stoppedNames.join(", ")}* telah dihentikan.\nAkun tersebut kini siap menerima instruksi baru tanpa hambatan.`;
            } else if (hadSession) {
                replyText = `🧹 *KONTEKS BERHASIL DI-RESET*\n\nRiwayat percakapan untuk akun *${activeAcc}* telah dibersihkan dari memori.\nKetik instruksi baru untuk memulai topik dari lembaran baru!`;
            } else {
                replyText = `✨ *KONTEKS BERSIH*\n\nKonteks obrolan untuk akun *${activeAcc}* sudah dalam kondisi bersih. Silakan ketik perintah atau instruksi barumu!`;
            }

            try {
                await sock.sendMessage(remoteJid, {
                    react: { text: "🛑", key: msg.key }
                });
            } catch (e) {}

            await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
            return;
        }

        // 0.8 PROMPT TERMINAL LINUX / BASH SHELL ($ <cmd>, > <cmd>, .sh <cmd>, .bash <cmd>, .terminal <cmd>, pm2 <cmd>)
        if (/^[\$>]\s*/i.test(trimmed) || /^\.(sh|bash|exec|terminal)(\s+|$)/i.test(trimmed) || /^pm2\s+/i.test(trimmed)) {
            await handleTerminalCommand(sock, remoteJid, msg, trimmed, isOwner);
            return;
        }

        // 0.85 9ROUTER AI GATEWAY & TOKEN SAVER (.9r, .9router, .9ai)
        if (/^\.(9r|9router|9ai)(\s+|$)/i.test(trimmed)) {
            await handleNineRouterCommand(sock, remoteJid, msg, trimmed, isOwner);
            return;
        }

        // 0.9 DOKUMEN PANDUAN LENGKAP TXT (.panduan / .panduan txt / .commands / .cmd)
        if (lower === ".panduan" || lower === "panduan" || lower === ".panduantxt" || lower === ".help txt" || lower === "help txt" || lower === ".commands" || lower === ".command") {
            await handlePanduanCommand(sock, remoteJid, msg);
            return;
        }

        // 1. MENU UTAMA (DUKUNGAN NATIVE DRAWER WHATSAPP + FALLBACK BERSIH)
        if (lower === ".menu" || lower === "menu" || lower.startsWith(".menu ") || lower.startsWith("menu ")) {
            const displayName = isOwner ? "Tuan" : (guestUser ? guestUser.name : pushName);
            const subMenu = lower.replace(/^\.?menu\s*/i, "").trim();

            if (subMenu === "all" || subMenu === "semua") {
                const menuMsg = getCleanMenuText(displayName, isOwner);
                await sock.sendMessage(remoteJid, {
                    text: menuMsg
                }, { quoted: msg });
                return;
            }

            if (subMenu && subMenu !== "menu") {
                const catText = getCategoryMenuText(subMenu, displayName, isOwner);
                if (catText) {
                    await sock.sendMessage(remoteJid, {
                        text: catText
                    }, { quoted: msg });
                    return;
                }

                const specificHelp = getSpecificHelp(subMenu);
                if (specificHelp) {
                    await sock.sendMessage(remoteJid, {
                        text: specificHelp
                    }, { quoted: msg });
                    return;
                }
            }

            // Tampilkan Native Flow single_select (Model Drawer Kategori)
            try {
                await sendNativeCategoryMenu(sock, remoteJid, {
                    userNumber: senderNum,
                    isOwner: isOwner,
                    buttonTitle: "📋 Pilih Menu",
                    footerText: `⚡ Powered by ${config.botName || "Antigravity Agent"} • rhmt.biz.id`
                }, msg);
            } catch (errNative) {
                console.error("[MENU NATIVE ERROR]:", errNative.message);
                const fallbackText = getNativeMenuOverviewText(senderNum, isOwner);
                await sock.sendMessage(remoteJid, {
                    text: fallbackText
                }, { quoted: msg });
            }
            return;
        }

        // 1.1 PANDUAN LENGKAP & PENJELASAN FITUR (.help / help / .help <perintah>)
        if (lower === ".help" || lower === "help" || lower.startsWith(".help ")) {
            const displayName = isOwner ? "Tuan" : (guestUser ? guestUser.name : pushName);
            const subCmd = lower.replace(/^\.help\s*/i, "").trim().replace(/^\./, "");
            if (subCmd) {
                const specificHelp = getSpecificHelp(subCmd);
                if (specificHelp) {
                    await sock.sendMessage(remoteJid, {
                        text: specificHelp
                    }, { quoted: msg });
                    return;
                }
            }

            const helpMsg = getMenuText(displayName, isOwner);
            await sock.sendMessage(remoteJid, {
                text: helpMsg
            }, { quoted: msg });
            return;
        }

        // 1.2 MENU FORMAT TEKS BIASA (.menuteks / .helpteks)
        if (lower === ".menuteks" || lower === ".helpteks") {
            const displayName = isOwner ? "Tuan" : pushName;
            const menuMsg = getMenuText(displayName, isOwner);
            await sock.sendMessage(remoteJid, {
                text: menuMsg,
                mentions: isOwner ? [] : [senderJid]
            }, { quoted: msg });
            return;
        }

        // 1.3 INFORMASI OWNER (.owner)
        if (lower === ".owner") {
            await sock.sendMessage(remoteJid, {
                text: `👑 *INFORMASI OWNER & PENGEMBANG*\n\n• *Owner:* Tuan Rahmat\n• *Website:* https://rhmt.biz.id\n• *GitHub:* https://github.com/rhmt-ofc\n• *Engine:* Gemini 3.8 Flash & Antigravity Agent`
            }, { quoted: msg });
            return;
        }

        // 1.4 CRM & MESSAGE RUNNER (.crm & .run)
        if (lower === ".crm" || lower.startsWith(".crm ")) {
            await handleCrmCommand(sock, remoteJid, msg, trimmed);
            return;
        }

        if (lower === ".run" || lower.startsWith(".run ")) {
            await handleRunCommand(sock, remoteJid, msg, isOwner, downloadMediaMessage, pino);
            return;
        }

        // 1.5 REMOTION VIDEO RENDERER (/remotion & .remotion)
        if (lower === ".remotion" || lower.startsWith(".remotion ") ||
            lower === "/remotion" || lower.startsWith("/remotion ") ||
            lower === ".render" || lower.startsWith(".render ") ||
            lower === "/render" || lower.startsWith("/render ")) {
            await handleRemotionCommand(sock, remoteJid, msg, trimmed, downloadMediaMessage, pino, isOwner);
            return;
        }

        // TAUTAN CEPAT DARI LIST MENU
        if (lower === ".porto" || lower === ".portofolio") {
            await sock.sendMessage(remoteJid, {
                text: `🌐 *PORTOFOLIO RESMI TUAN RAHMAT*\n\n• Website: https://rhmt.biz.id\n• Teknologi: React 19, TypeScript, 3D Spatial Canvas, AI Lab\n• Proyek & Eksplorasi: https://rhmt.biz.id/#archive`
            }, { quoted: msg });
            return;
        }

        if (lower === ".sc" || lower === ".sourcecode" || lower === ".github") {
            await sock.sendMessage(remoteJid, {
                text: `📦 *REPOSITORI GITHUB RESMI*\n\n• GitHub: https://github.com/rhmt-ofc\n• MatchaNovel Starter: https://github.com/rhmt-ofc/matchanovel-starter\n• Latihan TKA SMA: https://github.com/rhmt-ofc/tka-hmmodz\n• Portofolio: https://github.com/rhmt-ofc/My-portofolio`
            }, { quoted: msg });
            return;
        }

        if (lower === ".tka") {
            await sock.sendMessage(remoteJid, {
                text: `🎓 *PLATFORM LATIHAN TKA SMA*\n\n• Website Live: https://tka-hmmodz.vercel.app\n• Fitur: CBT Simulasi Berpengawas Anti-Curang, Lab Formula, 14 Modul PDF Asli.`
            }, { quoted: msg });
            return;
        }

        // LAPORAN KESEHATAN HARIAN VPS & BOT (.laporan / .report / .cekvps)
        if (lower === ".laporan" || lower === ".report" || lower === ".cekvps" || lower === ".health") {
            const reportMsg = generateDailyReport();
            await sock.sendMessage(remoteJid, { text: reportMsg }, { quoted: msg });
            return;
        }

        // 2. SYSTEM STATS COMMAND
        if (lower === ".system" || lower === ".spec" || lower === ".specs") {
            try {
                const specsText = getSystemSpecs(isOwner);
                await sock.sendMessage(remoteJid, { text: specsText }, { quoted: msg });
            } catch (e) {}
            return;
        }

        // 3. DAFTAR COMMAND (.daftar <nama>)
        if (lower.startsWith(".daftar")) {
            const nameParam = trimmed.replace(/^\.daftar\s*/i, "").trim();
            if (!nameParam) {
                await sock.sendMessage(remoteJid, {
                    text: `*Format Salah*\n\nContoh:\n*.daftar ${pushName}*`
                }, { quoted: msg });
                return;
            }
            registerUser(senderNum, nameParam);
            await sock.sendMessage(remoteJid, {
                text: `*REGISTRASI BERHASIL*\n\nSelamat datang, *${nameParam}*. Akunmu telah aktif.\nKetik *.menu* untuk melihat direktori layanan.`
            }, { quoted: msg });
            return;
        }

        // 4. TIKTOK DOWNLOADER COMMAND (.tt <url> [opsional_instruksi_ai])
        if (lower.startsWith(".tt ") || lower.startsWith(".tiktok ")) {
            const urlMatch = trimmed.match(/https?:\/\/[^\s]+/i);
            if (!urlMatch) {
                await sock.sendMessage(remoteJid, {
                    text: `*Link TikTok Tidak Ditemukan*\n\nContoh:\n*.tt https://vt.tiktok.com/ZSgeRuP9n/*\natau dengan olah AI:\n*.tt https://vt.tiktok.com/ZSgeRuP9n/ ambil audionya dan transkrip isinya*`
                }, { quoted: msg });
                return;
            }

            const rawAfter = trimmed.replace(/^\.(tt|tiktok)\s+/i, "");
            const extraPrompt = rawAfter.replace(urlMatch[0], "").trim();

            let waitMsg = null;
            try {
                // React loading ⏳ & presence typing
                try {
                    await sock.sendMessage(remoteJid, {
                        react: { text: "⏳", key: msg.key }
                    });
                } catch (e) {}
                await sock.sendPresenceUpdate("composing", remoteJid);

                waitMsg = await sock.sendMessage(remoteJid, {
                    text: extraPrompt 
                        ? `Mengambil TikTok & memproses AI: "${extraPrompt.substring(0, 45)}"...`
                        : "Mengambil video TikTok..."
                }, { quoted: msg });

                const ttResult = await downloadTikTok(urlMatch[0]);
                const captionFormatted = formatTikTokResponse(ttResult);
                let mediaUrl = null;
                let isSlideImages = false;

                if (typeof ttResult.data === "string" && ttResult.data.startsWith("http")) {
                    mediaUrl = ttResult.data;
                } else if (Array.isArray(ttResult.data) && ttResult.data.length > 0) {
                    isSlideImages = true;
                    mediaUrl = typeof ttResult.data[0] === "string" ? ttResult.data[0] : (ttResult.data[0]?.url || null);
                } else if (ttResult.video) {
                    mediaUrl = ttResult.video;
                } else if (ttResult.url) {
                    mediaUrl = ttResult.url;
                }

                if (!mediaUrl) {
                    throw new Error("Link media tidak ditemukan pada respon TikTok.");
                }

                const videoBuffer = await getBuffer(mediaUrl);

                if (extraPrompt) {
                    // Chained AI Workflow
                    const ttTaskId = "task_tt_" + Date.now();
                    const ttTaskDir = path.join(TEMP_DIR, ttTaskId);
                    fs.mkdirSync(ttTaskDir, { recursive: true });

                    const ttVideoFile = path.join(ttTaskDir, "input_tiktok.mp4");
                    fs.writeFileSync(ttVideoFile, videoBuffer);

                    const aiResult = await runAgyAgent(
                        ttTaskDir,
                        "ai",
                        extraPrompt,
                        [ttVideoFile],
                        captionFormatted,
                        remoteJid,
                        isOwner,
                        pushName,
                        null
                    );

                    const cleanResponse = formatWhatsAppText(aiResult.response) || "Selesai diolah oleh AI.";

                    if (aiResult.outputMedia && fs.existsSync(aiResult.outputMedia.path)) {
                        const med = aiResult.outputMedia;
                        const outBuf = fs.readFileSync(med.path);
                        const isLongCaption = cleanResponse.length > 1024;
                        let outCap = cleanResponse;

                        if (isLongCaption) {
                            let previewCap = cleanResponse.substring(0, 350);
                            const lastBreak = Math.max(previewCap.lastIndexOf("\n"), previewCap.lastIndexOf(". "));
                            if (lastBreak > 80) previewCap = previewCap.substring(0, lastBreak + 1);
                            outCap = `${previewCap.trim()}\n\n_(Penjelasan lengkap terlampir di bawah 👇)_`;
                        }

                        if (med.mediaType === "video") {
                            await sock.sendMessage(remoteJid, { video: outBuf, caption: outCap, mimetype: med.mime }, { quoted: msg });
                        } else if (med.mediaType === "image") {
                            await sock.sendMessage(remoteJid, { image: outBuf, caption: outCap }, { quoted: msg });
                        } else if (med.mediaType === "audio") {
                            await sock.sendMessage(remoteJid, { audio: outBuf, mimetype: med.mime, ptt: false }, { quoted: msg });
                        } else {
                            await sock.sendMessage(remoteJid, { document: outBuf, fileName: med.file, mimetype: med.mime, caption: outCap }, { quoted: msg });
                        }

                        if (isLongCaption || med.mediaType === "audio") {
                            await sock.sendMessage(remoteJid, { text: cleanResponse }, { quoted: msg });
                        }
                    } else {
                        await sock.sendMessage(remoteJid, {
                            text: `*HASIL PENGOLAHAN AI TIKTOK*\n\n${cleanResponse}`
                        }, { quoted: msg });
                    }

                    try {
                        if (waitMsg) await sock.sendMessage(remoteJid, { delete: waitMsg.key });
                    } catch (e) {}

                    setTimeout(() => {
                        try { fs.rmSync(ttTaskDir, { recursive: true, force: true }); } catch (e) {}
                    }, 30000);

                } else {
                    // Fast path langsung kirim video
                    await sock.sendMessage(remoteJid, {
                        video: videoBuffer,
                        caption: captionFormatted,
                        mimetype: "video/mp4"
                    }, { quoted: msg });

                    try {
                        if (waitMsg) await sock.sendMessage(remoteJid, { delete: waitMsg.key });
                    } catch (e) {}
                }

                // React centang ✅ saat selesai
                try {
                    await sock.sendMessage(remoteJid, {
                        react: { text: "✅", key: msg.key }
                    });
                } catch (e) {}
            } catch (ttErr) {
                console.error("[TT ERROR]", ttErr);
                await sock.sendMessage(remoteJid, {
                    text: `❌ Gagal memproses TikTok: ${ttErr.message}`
                }, { quoted: msg });
            } finally {
                try {
                    await sock.sendPresenceUpdate("paused", remoteJid);
                } catch (e) {}
            }
            return;
        }

        // ==========================================
        // NATIVE TOOLS (0 TOKEN & INSTAN < 2 DETIK)
        // ==========================================

        // .sound / .shazam <url_tt>
        if (lower.startsWith(".sound") || lower.startsWith(".shazam")) {
            await handleSoundCommand(sock, remoteJid, msg, trimmed);
            return;
        }

        // .ttmp3 <url_tt>
        if (lower.startsWith(".ttmp3")) {
            await handleTikTokMp3Command(sock, remoteJid, msg, trimmed);
            return;
        }

        // .ytdl <url_yt>
        if (lower.startsWith(".ytdl ") || lower.startsWith(".yt ")) {
            await handleYtdlCommand(sock, remoteJid, msg, trimmed, false);
            return;
        }

        // .ytmp3 <url_yt>
        if (lower.startsWith(".ytmp3 ")) {
            await handleYtdlCommand(sock, remoteJid, msg, trimmed, true);
            return;
        }

        // .status / .pm2 (Cek resource dan status PM2 bot)
        if (lower === ".status" || lower === ".pm2" || lower === "pm2" || lower === "status" || lower === "pm2 status" || lower === ".pm2 status") {
            await handleStatusCommand(sock, remoteJid, msg);
            return;
        }

        // .pm2 logs / pm2 logs (Lihat log PM2)
        if (lower === ".pm2 logs" || lower === "pm2 logs" || lower === ".logs" || lower === "logs") {
            await handlePm2LogsCommand(sock, remoteJid, msg, isOwner);
            return;
        }

        // .restart / pm2 restart (Khusus Owner)
        if (lower === ".restart" || lower === ".reboot-bot" || lower === "restart" || lower === "restart bot" || lower === ".pm2 restart" || lower === "pm2 restart" || lower === "reboot") {
            await handleRestartCommand(sock, remoteJid, msg, isOwner, activeProjects);
            return;
        }

        // .reload / .hotreload / reload (Khusus Owner)
        if (lower === ".reload" || lower === ".hotreload" || lower === "reload") {
            await handleReloadCommand(sock, remoteJid, msg, isOwner);
            return;
        }

        // .top
        if (lower === ".top") {
            await handleTopCommand(sock, remoteJid, msg);
            return;
        }

        // .ping
        if (lower === ".ping") {
            await handlePingCommand(sock, remoteJid, msg, Date.now());
            return;
        }

        // .ss / .screenshot <url_web>
        if (lower.startsWith(".ss ") || lower.startsWith(".screenshot ")) {
            await handleScreenshotCommand(sock, remoteJid, msg, trimmed);
            return;
        }

        // .dns / .ip <domain>
        if (lower.startsWith(".dns ") || lower.startsWith(".ip ")) {
            await handleDnsCommand(sock, remoteJid, msg, trimmed);
            return;
        }

        // .toimg / .topng
        if (lower === ".toimg" || lower === ".topng") {
            await handleToImgCommand(sock, remoteJid, msg, downloadMediaMessage, pino);
            return;
        }

        // .hdstatus / .clearstatus / .purestatus / .swhd (Khusus Owner / Whitelist User)
        if (lower.startsWith(".hdstatus") || lower.startsWith(".clearstatus") || lower.startsWith(".purestatus") || lower.startsWith(".swhd")) {
            await handleHdStatusCommand(sock, remoteJid, msg, downloadMediaMessage, pino, trimmed, isOwner, senderNum);
            return;
        }

        // .hd / .remini / .enhance
        if (lower === ".hd" || lower.startsWith(".hd ") || lower === ".remini" || lower.startsWith(".remini ") || lower === ".enhance" || lower.startsWith(".enhance ")) {
            await handleHdCommand(sock, remoteJid, msg, downloadMediaMessage, pino, trimmed, isOwner, senderNum);
            return;
        }

        // .img / .draw / .gambar <prompt> (Fast AI Image Generation via Diffusion Engine)
        if (lower.startsWith(".img ") || lower.startsWith(".draw ") || lower.startsWith(".gambar ") || lower.startsWith(".bikingambar ") || lower === ".img" || lower === ".draw") {
            await handleGenerateImageCommand(sock, remoteJid, msg, trimmed);
            return;
        }

        // .pint / .pinterest / .pin <query> (Pencarian & Reverse Pinterest Minimal 5 Foto)
        if (lower.startsWith(".pint") || lower.startsWith(".pinterest") || lower.startsWith(".pin ") || lower === ".pin") {
            await handlePinterestCommand(sock, remoteJid, msg, trimmed, downloadMediaMessage, pino);
            return;
        }

        // 5. REGISTRASI CHECK UNTUK TAMU (NON-OWNER)
        if (!isOwner) {
            if (!guestUser) {
                const ctx = msg.message?.extendedTextMessage?.contextInfo;
                const isQuotingBot = ctx && ctx.quotedMessage && (
                    (ctx.participant && ctx.participant.replace(/[^0-9]/g, "").includes(config.botNumber)) ||
                    (remoteJid.endsWith("@s.whatsapp.net"))
                );

                // Jika tamu reply ke pesan registrasi bot dengan namanya
                if (isQuotingBot && trimmed.length > 0 && !trimmed.startsWith(".")) {
                    registerUser(senderNum, trimmed);
                    await sock.sendMessage(remoteJid, {
                        text: `*REGISTRASI BERHASIL*\n\nTerima kasih, *${trimmed}*. Akunmu sudah terdaftar.\nKetik *.menu* untuk mulai menggunakan layanan.`
                    }, { quoted: msg });
                    return;
                }

                // Tamu mencoba command AI atau chat pribadi ke bot
                if (lower.startsWith(".ai") || lower.startsWith(".aimg") || isPrivate) {
                    await sock.sendMessage(remoteJid, {
                        text: `Halo @${pushName}\n\nUntuk menggunakan layanan ini, silakan registrasi terlebih dahulu.\n\nKetik: *.daftar <nama_kamu>*\nContoh: *.daftar ${pushName}*\natau reply pesan ini dengan namamu.`,
                        mentions: [senderJid]
                    }, { quoted: msg });
                    return;
                }
                return;
            }
        }

        const contextInfo = msg.message?.extendedTextMessage?.contextInfo ||
                            msg.message?.imageMessage?.contextInfo ||
                            msg.message?.videoMessage?.contextInfo ||
                            msg.message?.documentMessage?.contextInfo;
        const isQuoting = Boolean(contextInfo && contextInfo.quotedMessage);
        const quotedParticipant = (contextInfo?.participant || "").replace(/[^0-9]/g, "");

        // Deteksi apakah yang di-reply adalah pesan milik Bot
        const botNumClean = config.botNumber.replace(/[^0-9]/g, "");
        const botLidClean = "38410664284193";
        const myJidClean = (sock?.user?.id || "").split(":")[0].replace(/[^0-9]/g, "");
        const myLidClean = (sock?.user?.lid || "").split(":")[0].replace(/[^0-9]/g, "");

        const botMatches = [botNumClean, botLidClean, myJidClean, myLidClean].filter(Boolean);
        const matchesBotParticipant = quotedParticipant ? botMatches.some(id => quotedParticipant.includes(id) || id.includes(quotedParticipant)) : false;

        const isQuotingBot = isQuoting && (
            contextInfo?.quotedMessage?.fromMe === true ||
            (contextInfo?.participant && matchesBotParticipant) ||
            (isPrivate && (!contextInfo?.participant || quotedParticipant === "" || matchesBotParticipant))
        );

        // Deteksi apakah pesan yang di-reply mengandung media (gambar/video/dokumen)
        const isQuotingMedia = isQuoting && Boolean(
            contextInfo.quotedMessage.imageMessage ||
            contextInfo.quotedMessage.videoMessage ||
            contextInfo.quotedMessage.documentMessage ||
            Object.keys(contextInfo.quotedMessage)[0] === "imageMessage" ||
            Object.keys(contextInfo.quotedMessage)[0] === "videoMessage" ||
            Object.keys(contextInfo.quotedMessage)[0] === "documentMessage"
        );

        // 6. DETEKSI COMMAND AI / AGEN (SUPER-ADMIN) / FAST / AUTO-REPLY / REPLY CONTINUATION
        let cmd = null;
        let promptClean = trimmed;

        if (/^\.agen(\s+|$)/i.test(trimmed)) {
            if (!isOwner) {
                await sock.sendMessage(remoteJid, {
                    text: `⛔ *AKSES KHUSUS OWNER*\n\nFitur *.agen* (Autonomous Super-Admin) hanya dapat diakses oleh Tuan Rahmat.\nUntuk pengguna umum, silakan gunakan fitur *.ai <perintah>*`
                }, { quoted: msg });
                return;
            }
            cmd = "agen";
            promptClean = trimmed.replace(/^\.agen\s*/i, "").trim();
        } else if (/^\.(fast|chat)(\s+|$)/i.test(trimmed)) {
            cmd = "fast";
            promptClean = trimmed.replace(/^\.(fast|chat)\s*/i, "").trim();
        } else if (/^\.aimg(\s+|$)/i.test(trimmed)) {
            cmd = "fast"; // .aimg baca gambar cepat
            promptClean = trimmed.replace(/^\.aimg\s*/i, "").trim();
        } else if (/^\.ai(\s+|$)/i.test(trimmed)) {
            promptClean = trimmed.replace(/^\.ai\s*/i, "").trim();
            const routed = aiRouter.classify(promptClean, isMedia, null, isOwner);
            cmd = (isOwner && routed.mode === "agen") ? "agen" : routed.mode;
        } else if (isQuotingBot && trimmed.length > 0 && !trimmed.startsWith(".")) {
            // Reply ke respon bot: klasifikasi cerdas
            const routed = aiRouter.classify(trimmed, isMedia, null, isOwner);
            cmd = (isOwner && routed.mode === "agen") ? "agen" : routed.mode;
            promptClean = trimmed;
        } else if (isPrivate && trimmed.length > 0 && !trimmed.startsWith(".")) {
            // Di chat pribadi (1-on-1): Klasifikasi cerdas Fast vs Agen!
            const routed = aiRouter.classify(trimmed, isMedia, null, isOwner);
            cmd = (isOwner && routed.mode === "agen") ? "agen" : routed.mode;
            promptClean = trimmed;
        } else if (isPrivate && isMedia && !trimmed.startsWith(".")) {
            // Di chat pribadi jika kirim media tanpa command
            const routed = aiRouter.classify(caption || trimmed, isMedia, null, isOwner);
            cmd = (isOwner && routed.mode === "agen") ? "agen" : routed.mode;
            promptClean = trimmed;
        }

        // 7. FILTER KEAMANAN TRIGGER DI GRUP & PRIVATE:
        // Di grup, AI HANYA aktif jika ada awalan .ai / .agen atau reply langsung ke chat bot
        if (isGroup && !cmd) {
            return;
        }

        // Jangan trigger jika tidak ada command dan bukan media chat pribadi
        if (!cmd && !isMedia) return;

        // Jika kirim media polos tanpa caption/command di mana pun, jangan trigger AI
        if (isMedia && !cmd && !trimmed) {
            return;
        }

        const resolvedName = isOwner ? "Tuan" : (guestUser ? guestUser.name : pushName);
        const bufferKey = `${remoteJid}_${isOwner ? "owner" : senderNum}`;
        let session = userBuffers.get(bufferKey);

        if (!session) {
            // Beri respon instan: react loading ⏳ (hanya mode agen/analisis) dan status mengetik (composing)
            if (cmd === "agen") {
                try {
                    await sock.sendMessage(remoteJid, {
                        react: { text: "⏳", key: msg.key }
                    });
                } catch (e) {}
            }
            try {
                await sock.sendPresenceUpdate("composing", remoteJid);
            } catch (e) {}

            const activeAcc = agyAccountManager.getAccountForChat(remoteJid);
            const sessionKey = buildSessionKey(remoteJid, activeAcc, isOwner, resolvedName);
            const existingSess = chatSessions.get(sessionKey);

            let taskDir;
            if (cmd === "fast" || activeAccountProcesses.has(activeAcc)) {
                const taskId = (cmd === "fast" ? "fast_" : "task_") + Date.now() + "_" + Math.floor(Math.random() * 1000);
                taskDir = path.join(TEMP_DIR, taskId);
                fs.mkdirSync(taskDir, { recursive: true });
            } else {
                taskDir = existingSess?.taskDir;
                if (!taskDir || !fs.existsSync(taskDir)) {
                    const taskId = "task_" + Date.now();
                    taskDir = path.join(TEMP_DIR, taskId);
                    fs.mkdirSync(taskDir, { recursive: true });
                }
            }

            session = {
                commandType: cmd || "ai",
                taskDir,
                inputFiles: [],
                textPrompt: promptClean,
                quotedText: "",
                timer: null,
                originMsg: msg,
                isOwner,
                userName: resolvedName
            };
            userBuffers.set(bufferKey, session);

            if (contextInfo && contextInfo.quotedMessage) {
                const qMsgRaw = contextInfo.quotedMessage;
                const qMsg = extractActualMessage(qMsgRaw) || qMsgRaw;
                const qType = Object.keys(qMsg)[0];

                if (qType === "imageMessage" || qType === "videoMessage" || qType === "documentMessage") {
                    try {
                        const qBuffer = await downloadMediaMessage(
                            { message: qMsg },
                            "buffer",
                            {},
                            { logger: pino({ level: "silent" }) }
                        );
                        let qExt = qType === "videoMessage" ? ".mp4" : qType === "documentMessage" ? (path.extname(qMsg.documentMessage?.fileName || ".pdf") || ".pdf") : ".jpg";
                        const qFilePath = path.join(taskDir, `quoted_media${qExt}`);
                        fs.writeFileSync(qFilePath, qBuffer);
                        session.inputFiles.push(qFilePath);
                    } catch (qErr) {}
                }

                const qText = qMsg.conversation ||
                              qMsg.extendedTextMessage?.text ||
                              qMsg.imageMessage?.caption ||
                              qMsg.videoMessage?.caption ||
                              qMsg.documentMessage?.caption ||
                              qMsg.interactiveMessage?.body?.text ||
                              qMsgRaw.viewOnceMessage?.message?.interactiveMessage?.body?.text ||
                              "";
                if (qText) {
                    session.quotedText = qText;
                }
            }
        } else {
            if (textContent && textContent.trim().length > 0) {
                const clean = textContent.replace(/^\.(agen|aimg|ai)\s*/i, "").trim();
                session.textPrompt = (session.textPrompt + " " + clean).trim();
            }
        }

        if (session.timer) {
            clearTimeout(session.timer);
        }

        if (isMedia) {
            try {
                const buffer = await downloadMediaMessage(
                    msg,
                    "buffer",
                    {},
                    { logger: pino({ level: "silent" }) }
                );
                let fileExt = ".jpg";
                let customName = null;

                if (isVideo) fileExt = ".mp4";
                else if (isAudio) fileExt = ".mp3";
                else if (isDocument) {
                    customName = msg.message?.documentMessage?.fileName;
                    fileExt = customName ? path.extname(customName) : ".bin";
                }

                const finalName = customName || `input_${session.inputFiles.length + 1}${fileExt}`;
                const mediaPath = path.join(session.taskDir, finalName);
                fs.writeFileSync(mediaPath, buffer);
                session.inputFiles.push(mediaPath);
            } catch (err) {}
        }

        if (session.inputFiles.length === 0 && recentChatImages.has(remoteJid)) {
            const recent = recentChatImages.get(remoteJid);
            if (recent.length > 0 && (/\b(gambar|foto)\s+ini\b/i.test(lower) || /\b(edit|ubah)\s+(gambar|foto)\b/i.test(lower))) {
                const lastImg = recent[recent.length - 1];
                const restoredPath = path.join(session.taskDir, "restored_recent.jpg");
                fs.writeFileSync(restoredPath, lastImg.buffer);
                session.inputFiles.push(restoredPath);
            }
        }

        const debounceDelay = (session.commandType === "fast" && session.inputFiles.length === 0) ? 350 : 1200;
        session.timer = setTimeout(() => {
            processUserBuffer(sock, remoteJid, session.originMsg, bufferKey);
        }, debounceDelay);
    });
}

startBot();
