/**
 * nineRouterHelper.js - WhatsApp Agent Bot Helper untuk 9Router
 * Mengelola 9Router AI Gateway & Token Saver mandiri serba dari WhatsApp:
 * - Status & Health Monitoring (PM2, Port 20128, Uptime)
 * - Manajemen Provider (Tambah, Hapus, Cek API Key & Koneksi)
 * - Auto-connect Provider Gratis (Kilo / OpenRouter Free)
 * - Query Chat AI langsung via Gateway 9Router (.9ai <prompt>)
 * - Kontrol Service PM2 9Router
 */

const fs = require("fs");
const path = require("path");
const { execSync, exec } = require("child_process");

const ROUTER_BASE = "http://127.0.0.1:20128";
const DEFAULT_PASSWORD = process.env.ROUTER_PASSWORD || "123456";
const BOT_API_KEY = "sk-126f3551cde19729-hha6c8-42358f4d";

let cachedAuthCookie = null;
let authCookieExpire = 0;

/**
 * Temukan lokasi file data.sqlite milik 9Router
 */
function getDatabasePath() {
    const candidatePaths = [
        "/home/rdev/.gemini/profiles/rhteaster/.9router/db/data.sqlite",
        "/home/rdev/.9router/db/data.sqlite",
        path.join(process.env.HOME || "/home/rdev", ".9router/db/data.sqlite")
    ];

    for (const p of candidatePaths) {
        if (fs.existsSync(p)) return p;
    }
    return candidatePaths[0];
}

/**
 * Login otomatis ke 9Router API untuk mendapatkan cookie sesi admin
 */
async function getAuthCookie() {
    const now = Date.now();
    if (cachedAuthCookie && now < authCookieExpire) {
        return cachedAuthCookie;
    }

    try {
        const res = await fetch(`${ROUTER_BASE}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: DEFAULT_PASSWORD }),
            signal: AbortSignal.timeout(4000)
        });

        if (res.ok) {
            const setCookie = res.headers.get("set-cookie");
            if (setCookie) {
                cachedAuthCookie = setCookie.split(";")[0];
                authCookieExpire = now + 12 * 60 * 60 * 1000; // 12 jam
                return cachedAuthCookie;
            }
        }
    } catch (_) {}
    return null;
}

/**
 * Cek status service 9router di PM2 dan REST API
 */
async function getRouterStatus() {
    let pm2Status = "Offline";
    let pm2Uptime = "-";
    let pm2Memory = "-";
    let pm2Cpu = "0%";

    try {
        const out = execSync("pm2 jlist", { timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).toString();
        const list = JSON.parse(out);
        const item = list.find(p => p.name === "9router");
        if (item) {
            pm2Status = item.pm2_env?.status || "Unknown";
            const upSec = Math.floor((Date.now() - (item.pm2_env?.pm_uptime || Date.now())) / 1000);
            pm2Uptime = upSec > 3600 ? `${Math.floor(upSec / 3600)}j ${Math.floor((upSec % 3600) / 60)}m` : `${Math.floor(upSec / 60)}m`;
            pm2Memory = `${Math.round((item.monit?.memory || 0) / (1024 * 1024))} MB`;
            pm2Cpu = `${item.monit?.cpu || 0}%`;
        }
    } catch (_) {}

    let apiOnline = false;
    try {
        const res = await fetch(`${ROUTER_BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
            const data = await res.json();
            apiOnline = data.ok === true;
        }
    } catch (_) {}

    const providers = await listProviders();

    return {
        pm2Status,
        pm2Uptime,
        pm2Memory,
        pm2Cpu,
        apiOnline,
        port: 20128,
        endpoint: `${ROUTER_BASE}/v1`,
        dashboard: `${ROUTER_BASE}/dashboard`,
        apiKey: BOT_API_KEY,
        providerCount: providers.length,
        providers
    };
}

/**
 * Mengambil daftar provider yang terhubung
 */
async function listProviders() {
    const cookie = await getAuthCookie();
    if (cookie) {
        try {
            const res = await fetch(`${ROUTER_BASE}/api/providers`, {
                headers: { Cookie: cookie },
                signal: AbortSignal.timeout(3000)
            });
            if (res.ok) {
                const data = await res.json();
                return data.connections || [];
            }
        } catch (_) {}
    }

    // Fallback baca langsung dari database SQLite jika API internal sedang sibuk
    try {
        const dbPath = getDatabasePath();
        if (fs.existsSync(dbPath)) {
            const pyCmd = `python3 -c "import sqlite3, json; conn = sqlite3.connect('${dbPath}'); conn.row_factory = sqlite3.Row; rows = [dict(r) for r in conn.execute('SELECT id, provider, authType, name, priority, isActive FROM providerConnections').fetchall()]; print(json.dumps(rows))"`;
            const out = execSync(pyCmd, { timeout: 3000 }).toString();
            return JSON.parse(out);
        }
    } catch (_) {}

    return [];
}

/**
 * Menambahkan provider baru ke 9Router
 */
async function addProvider(providerKey, apiKey, customName = null) {
    const cookie = await getAuthCookie();
    const cleanProvider = String(providerKey).toLowerCase().trim();
    const cleanApiKey = String(apiKey).trim();

    const providerMap = {
        "gemini": { id: "gemini", name: "Google Gemini AI Studio" },
        "google": { id: "gemini", name: "Google Gemini AI Studio" },
        "openai": { id: "openai", name: "OpenAI Platform" },
        "deepseek": { id: "deepseek", name: "DeepSeek AI" },
        "groq": { id: "groq", name: "Groq Cloud Fast LPU" },
        "openrouter": { id: "openrouter", name: "OpenRouter Unified" },
        "anthropic": { id: "anthropic", name: "Anthropic Claude" },
        "claude": { id: "anthropic", name: "Anthropic Claude" },
        "cohere": { id: "cohere", name: "Cohere AI" },
        "xai": { id: "xai", name: "xAI Grok" },
        "grok": { id: "xai", name: "xAI Grok" },
        "mistral": { id: "mistral", name: "Mistral AI" },
        "minimax": { id: "minimax", name: "MiniMax Global" },
        "kimi": { id: "kimi", name: "Moonshot Kimi" },
        "cerebras": { id: "cerebras", name: "Cerebras Inference" },
        "nebius": { id: "nebius", name: "Nebius Token Studio" }
    };

    const target = providerMap[cleanProvider] || { id: cleanProvider, name: customName || cleanProvider };
    const displayName = customName || target.name;

    const payload = {
        provider: target.id,
        apiKey: cleanApiKey,
        name: displayName,
        priority: 1,
        globalPriority: 1
    };

    if (cookie) {
        try {
            const res = await fetch(`${ROUTER_BASE}/api/providers`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Cookie: cookie
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(6000)
            });

            const resData = await res.json().catch(() => ({}));
            if (res.ok) {
                return { success: true, message: `Provider *${displayName}* berhasil disambungkan ke 9Router!`, data: resData };
            } else {
                return { success: false, error: resData.error || `HTTP ${res.status}: Gagal menyimpan provider.` };
            }
        } catch (e) {
            return { success: false, error: e.message };
        }
    }

    return { success: false, error: "Gagal mengotentikasi sesi 9Router." };
}

/**
 * Menghapus koneksi provider dari 9Router
 */
async function removeProvider(targetIdOrName) {
    const cookie = await getAuthCookie();
    const providers = await listProviders();
    const clean = String(targetIdOrName).toLowerCase().trim();

    const found = providers.find(p => 
        p.id.toLowerCase() === clean || 
        (p.name && p.name.toLowerCase().includes(clean)) ||
        (p.provider && p.provider.toLowerCase().includes(clean))
    );

    if (!found) {
        return { success: false, error: `Provider "${targetIdOrName}" tidak ditemukan di daftar koneksi.` };
    }

    if (cookie) {
        try {
            const res = await fetch(`${ROUTER_BASE}/api/providers/${found.id}`, {
                method: "DELETE",
                headers: { Cookie: cookie },
                signal: AbortSignal.timeout(5000)
            });

            if (res.ok) {
                return { success: true, name: found.name || found.provider };
            }
        } catch (e) {
            return { success: false, error: e.message };
        }
    }

    // Fallback SQLite deletion
    try {
        const dbPath = getDatabasePath();
        const pyCmd = `python3 -c "import sqlite3; conn = sqlite3.connect('${dbPath}'); conn.execute('DELETE FROM providerConnections WHERE id=?', ('${found.id}',)); conn.commit()"`;
        execSync(pyCmd, { timeout: 3000 });
        return { success: true, name: found.name || found.provider };
    } catch (e) {
        return { success: false, error: e.message };
    }
}

/**
 * Ambil daftar model gratis (Kilo / OpenRouter Free)
 */
async function getFreeModels() {
    const cookie = await getAuthCookie();
    if (cookie) {
        try {
            const res = await fetch(`${ROUTER_BASE}/api/providers/kilo/free-models`, {
                headers: { Cookie: cookie },
                signal: AbortSignal.timeout(5000)
            });
            if (res.ok) {
                const data = await res.json();
                return data.models || [];
            }
        } catch (_) {}
    }
    return [];
}

/**
 * Eksekusi chat prompt langsung melalui 9Router OpenAI-compatible API
 */
async function ask9Router(promptText, model = null) {
    const selectedModel = model || "gemini/gemini-2.5-flash";

    try {
        const res = await fetch(`${ROUTER_BASE}/v1/chat/completions`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${BOT_API_KEY}`
            },
            body: JSON.stringify({
                model: selectedModel,
                messages: [
                    { role: "system", content: "You are an intelligent assistant routing through 9Router." },
                    { role: "user", content: promptText }
                ],
                temperature: 0.7
            }),
            signal: AbortSignal.timeout(30000)
        });

        if (res.ok) {
            const data = await res.json();
            const reply = data.choices?.[0]?.message?.content || "(Tidak ada balasan dari model)";
            const usage = data.usage || {};
            return {
                success: true,
                reply,
                model: data.model || selectedModel,
                usage
            };
        } else {
            const errJson = await res.json().catch(() => ({}));
            return {
                success: false,
                error: errJson.error?.message || `HTTP ${res.status}: Gagal memproses permintaan AI.`
            };
        }
    } catch (e) {
        return { success: false, error: e.message };
    }
}

/**
 * Handler Utama Perintah 9Router dari WhatsApp
 * Format trigger: .9r, .9router, .9ai
 */
async function handleNineRouterCommand(sock, remoteJid, msg, rawText, isOwner) {
    const trimmed = rawText.trim();
    const lower = trimmed.toLowerCase();

    // 1. Eksekusi Prompt AI Langsung via 9Router (.9ai <prompt> atau .9r ask <prompt>)
    if (lower.startsWith(".9ai") || lower.startsWith(".9r ask ") || lower.startsWith(".9router ask ")) {
        let promptText = "";
        if (lower.startsWith(".9ai")) {
            promptText = trimmed.replace(/^\.9ai\s*/i, "").trim();
        } else {
            promptText = trimmed.replace(/^\.(9r|9router)\s+ask\s+/i, "").trim();
        }

        if (!promptText) {
            await sock.sendMessage(remoteJid, {
                text: `💡 *CARA TANYA AI VIA 9ROUTER:*\n\nKetik: *.9ai <pertanyaan/instruksi>*\nContoh: *.9ai Buatkan fungsi JavaScript debounce sederhana*\n\n_Prompt akan dirutekan melalui gateway lokal 9Router dengan kompresi RTK Token Saver._`
            }, { quoted: msg });
            return;
        }

        try {
            await sock.sendPresenceUpdate("composing", remoteJid);
        } catch (_) {}

        const result = await ask9Router(promptText);
        if (result.success) {
            const promptTokens = result.usage.prompt_tokens || 0;
            const completionTokens = result.usage.completion_tokens || 0;
            const totalTokens = result.usage.total_tokens || 0;

            let responseText = `🔀 *9ROUTER AI RESPONSE*\n`;
            responseText += `🤖 *Model:* \`${result.model}\`\n`;
            responseText += `📊 *Token:* ${totalTokens} (${promptTokens} in / ${completionTokens} out)\n`;
            responseText += `━━━━━━━━━━━━━━━━━━━━━\n\n`;
            responseText += result.reply;

            await sock.sendMessage(remoteJid, { text: responseText }, { quoted: msg });
        } else {
            await sock.sendMessage(remoteJid, {
                text: `❌ *GAGAL MEMPROSES VIA 9ROUTER*\n\n*Penyebab:* ${result.error}\n\n_Pastikan minimal satu provider sudah terhubung di 9Router (ketik *.9r status* atau *.9r add <provider> <apiKey>)._`
            }, { quoted: msg });
        }
        return;
    }

    // 2. Parse Subcommand 9Router (.9r <subcommand>)
    const args = trimmed.replace(/^\.(9r|9router)\s*/i, "").trim().split(/\s+/);
    const sub = (args[0] || "").toLowerCase();

    // Subcommand: .9r status / .9r info
    if (sub === "status" || sub === "info" || sub === "cek") {
        const s = await getRouterStatus();
        const statusBadge = s.apiOnline ? "🟢 ONLINE (200 OK)" : "🔴 OFFLINE / GAGAL";

        let text = `⚡ *STATUS LENGKAP 9ROUTER GATEWAY*\n\n`;
        text += `• *Status Layanan:* ${statusBadge}\n`;
        text += `• *PM2 Service:* \`9router\` (*${s.pm2Status}*)\n`;
        text += `• *Uptime Server:* ${s.pm2Uptime}\n`;
        text += `• *Beban CPU / RAM:* ${s.pm2Cpu} / ${s.pm2Memory}\n`;
        text += `• *Port Lokal:* \`${s.port}\` (IPv4)\n`;
        text += `• *OpenAI Base URL:* \`${s.endpoint}\`\n`;
        text += `• *API Key Bot:* \`${s.apiKey}\`\n`;
        text += `• *Provider Terhubung:* *${s.providerCount} Akun*\n\n`;

        if (s.providers.length > 0) {
            text += `*Daftar Provider Aktif:*\n`;
            s.providers.forEach((p, idx) => {
                text += `> ${idx + 1}. *${p.name || p.provider}* [${p.provider.toUpperCase()}] — Prioritas: ${p.priority || 1}\n`;
            });
            text += `\n`;
        } else {
            text += `⚠️ *Belum ada provider tersambung.*\nKetik *.9r add <provider> <apiKey>* atau *.9r free* untuk menghubungkan provider gratis.\n\n`;
        }

        text += `_Ketik *.9r help* untuk panduan perintah lengkap._`;
        await sock.sendMessage(remoteJid, { text }, { quoted: msg });
        return;
    }

    // Subcommand: .9r providers / .9r list
    if (sub === "providers" || sub === "list" || sub === "akun") {
        const providers = await listProviders();
        if (providers.length === 0) {
            await sock.sendMessage(remoteJid, {
                text: `📭 *BELUM ADA PROVIDER TERHUBUNG DI 9ROUTER*\n\nUntuk menyambungkan provider baru, kirimkan perintah:\n*.9r add <provider> <apiKey>*\n\n*Contoh:*\n• *.9r add gemini AIzaSy...*\n• *.9r add deepseek sk-...*\n• *.9r add groq gsk_...*\n• *.9r add openrouter sk-or-...*\n\nAtau ketik *.9r free* untuk melihat & mengaktifkan model gratisan!`
            }, { quoted: msg });
            return;
        }

        let text = `📋 *DAFTAR PROVIDER TERHUBUNG (${providers.length})*\n\n`;
        providers.forEach((p, idx) => {
            text += `*${idx + 1}. ${p.name || p.provider}*\n`;
            text += `• Provider: \`${p.provider}\`\n`;
            text += `• ID Koneksi: \`${p.id}\`\n`;
            text += `• Status: ${p.isActive ? "🟢 Aktif" : "⚪ Nonaktif"}\n\n`;
        });
        text += `_Untuk menghapus, ketik: *.9r del <id_koneksi>_`;
        await sock.sendMessage(remoteJid, { text }, { quoted: msg });
        return;
    }

    // Subcommand: .9r add / .9r login <provider> <apiKey> [nama]
    if (sub === "add" || sub === "login" || sub === "connect") {
        if (!isOwner) {
            await sock.sendMessage(remoteJid, {
                text: `⛔ Perintah penambahan provider 9Router khusus untuk Owner (Tuan Rahmat).`
            }, { quoted: msg });
            return;
        }

        const providerKey = args[1];
        const apiKey = args[2];
        const customName = args.slice(3).join(" ") || null;

        if (!providerKey || !apiKey) {
            await sock.sendMessage(remoteJid, {
                text: `ℹ️ *FORMAT MENAMBAHKAN PROVIDER:*\n\n*.9r add <provider> <apiKey> [nama_opsional]*\n\n*Pilihan Provider Didukung:*\n• \`gemini\` (Google AI Studio Key)\n• \`deepseek\` (DeepSeek Key)\n• \`openai\` (OpenAI API Key)\n• \`groq\` (Groq LPU Key)\n• \`openrouter\` (OpenRouter Key)\n• \`anthropic\` (Claude API Key)\n• \`cohere\` / \`xai\` / \`mistral\`\n\n*Contoh:*\n*.9r add gemini AIzaSyAbc123... Akun Gemini Utama*`
            }, { quoted: msg });
            return;
        }

        try {
            await sock.sendPresenceUpdate("composing", remoteJid);
        } catch (_) {}

        const res = await addProvider(providerKey, apiKey, customName);
        if (res.success) {
            await sock.sendMessage(remoteJid, {
                text: `✅ *PROVIDER BERHASIL DISAMBUNGKAN!*\n\n${res.message}\n\nSekarang model dari provider ini sudah aktif di gateway lokal 9Router dan siap digunakan melalui *.9ai* atau integrasi OpenCode/CLI! 🚀`
            }, { quoted: msg });
        } else {
            await sock.sendMessage(remoteJid, {
                text: `❌ *GAGAL MENAMBAHKAN PROVIDER*\n\n*Penyebab:* ${res.error}\n\n_Pastikan API Key valid dan format provider sudah benar._`
            }, { quoted: msg });
        }
        return;
    }

    // Subcommand: .9r del / .9r hapus <idOrName>
    if (sub === "del" || sub === "hapus" || sub === "remove") {
        if (!isOwner) {
            await sock.sendMessage(remoteJid, { text: `⛔ Khusus Owner.` }, { quoted: msg });
            return;
        }

        const target = args[1];
        if (!target) {
            await sock.sendMessage(remoteJid, {
                text: `Format: *.9r del <id_atau_nama_provider>*\nKetik *.9r list* untuk melihat daftar ID.`
            }, { quoted: msg });
            return;
        }

        const res = await removeProvider(target);
        if (res.success) {
            await sock.sendMessage(remoteJid, {
                text: `🗑️ Provider *${res.name}* berhasil dihapus dari 9Router.`
            }, { quoted: msg });
        } else {
            await sock.sendMessage(remoteJid, {
                text: `❌ *Gagal menghapus:* ${res.error}`
            }, { quoted: msg });
        }
        return;
    }

    // Subcommand: .9r free (Daftar Model Gratis)
    if (sub === "free" || sub === "gratis") {
        const freeList = await getFreeModels();
        if (freeList.length === 0) {
            await sock.sendMessage(remoteJid, {
                text: `ℹ️ *MODEL GRATIS 9ROUTER*\n\n9Router mendukung akses model gratisan (seperti NVIDIA Nemotron 1M Context, Reflection Beam, dan Kilo Auto-Free).\n\nUntuk menyambungkannya, Tuan cukup menghubungkan provider OpenRouter / Kilo:\n*.9r add openrouter <sk-or-key>*`
            }, { quoted: msg });
            return;
        }

        let text = `🎁 *DAFTAR MODEL GRATIS (ZERO COST) 9ROUTER*\n\n`;
        freeList.slice(0, 10).forEach((m, idx) => {
            const ctxK = Math.round((m.context_length || 0) / 1000);
            text += `> ${idx + 1}. *${m.name}*\n   ID: \`${m.id}\` (${ctxK}k Context)\n`;
        });
        text += `\nModel-model di atas dapat langsung dipanggil via endpoint 9Router tanpa biaya token! ⚡`;
        await sock.sendMessage(remoteJid, { text }, { quoted: msg });
        return;
    }

    // Subcommand: .9r restart (Restart PM2 9router)
    if (sub === "restart" || sub === "reboot") {
        if (!isOwner) {
            await sock.sendMessage(remoteJid, { text: `⛔ Khusus Owner.` }, { quoted: msg });
            return;
        }

        await sock.sendMessage(remoteJid, {
            text: `🔄 *Merestart service PM2 9router...*`
        }, { quoted: msg });

        try {
            execSync("pm2 restart 9router", { timeout: 10000 });
            await sock.sendMessage(remoteJid, {
                text: `✅ Service \`9router\` berhasil direstart dan online kembali di port 20128!`
            }, { quoted: msg });
        } catch (e) {
            await sock.sendMessage(remoteJid, {
                text: `❌ Gagal restart 9router: ${e.message}`
            }, { quoted: msg });
        }
        return;
    }

    // Default: Tampilkan Menu Utama 9Router (.9r / .9router)
    const s = await getRouterStatus();
    const statusIcon = s.apiOnline ? "🟢 Aktif" : "🔴 Tidak Aktif";

    let menu = `🔀 *9ROUTER AI GATEWAY & TOKEN SAVER*
• Status: *${statusIcon}* (Port ${s.port})
• Provider Terhubung: *${s.providerCount} Akun*
• Endpoint: \`${s.endpoint}\`
• Bot Key: \`${s.apiKey}\`

━━━━━━━━━━━━━━━━━━━━━
📋 *KUMPULAN PERINTAH WHATSAPP:*

• *.9r status*
  Cek detail resource CPU, RAM, uptime, dan endpoint 9Router.

• *.9r providers* (atau *.9r list*)
  Lihat semua API key & provider yang tersambung.

• *.9r add <provider> <apiKey> [nama]*
  Sambungkan provider AI langsung dari chat WA (Gemini, DeepSeek, OpenAI, Groq, OpenRouter, dll).

• *.9r del <id/nama>*
  Hapus koneksi provider tertentu.

• *.9r free*
  Daftar katalog model AI gratis (zero cost) 9Router.

• *.9ai <pertanyaan>*
  Tanya AI langsung melalui routing gateway 9Router hemat token!

• *.9r restart*
  Muat ulang proses background 9router di PM2.
━━━━━━━━━━━━━━━━━━━━━
_⚡ Powered by 9Router Local VPS & WhatsApp Agent Bot_`;

    await sock.sendMessage(remoteJid, { text: menu }, { quoted: msg });
}

module.exports = {
    getRouterStatus,
    listProviders,
    addProvider,
    removeProvider,
    getFreeModels,
    ask9Router,
    handleNineRouterCommand,
    ROUTER_BASE,
    BOT_API_KEY
};
