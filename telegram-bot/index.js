const { Telegraf, Markup } = require("telegraf");
const fs = require("fs");
const path = require("path");
const https = require("https");
const dns = require("dns");

// Paksa prioritas IPv4 karena network VPS tidak memiliki routing IPv6 ke api.telegram.org
dns.setDefaultResultOrder("ipv4first");

const config = require("./config");
const { executeShell } = require("./tools/terminal");
const {
    getSystemStatus,
    getPm2List,
    getRepoList,
    cleanSystemCache,
    escapeHtml
} = require("./tools/systemMonitor");
const { runAgyTask } = require("./tools/aiAgent");
const aiRouter = require("./tools/aiRouter");
const {
    handlePhotoMessage,
    handleAnimationOrVideoMessage,
    handleDocumentMessage,
    handleReplyToMedia,
    sendFileToUser
} = require("./tools/mediaHandler");
const {
    getActiveModel,
    setActiveModel,
    renderModelMessage,
    renderFamilyTiersMessage
} = require("./tools/modelManager");
const {
    switchAccount,
    renderSwitchMessage,
    getActiveAccountName
} = require("./tools/accountManager");
const { markdownToTelegramHtml } = require("./tools/telegramFormatter");
const { handleDns, handlePing } = require("./tools/webTools");
const { handleNineRouterCommand } = require("./tools/nineRouter");

// Agen HTTPS forced IPv4 agar tidak hang/timeout akibat IPv6 unreachable
const agent = new https.Agent({ family: 4, keepAlive: true });
const bot = new Telegraf(config.botToken, {
    telegram: { agent },
    handlerTimeout: Infinity
});

// Global state untuk melacak tugas agen yang sedang berjalan
let activeAgentTask = null;

// ==========================================
// 1. GLOBAL ERROR HANDLER
// ==========================================
bot.catch((err, ctx) => {
    console.error(`[TELEGRAM CATCH ERROR] on update ${ctx.update?.update_id}:`, err);
    try {
        ctx.reply(`Kendala internal: ${err.message || "Unknown error"}`).catch(() => {});
    } catch (_) {}
});

// ==========================================
// 2. KEAMANAN: MIDDLEWARE KHUSUS OWNER
// ==========================================
bot.use(async (ctx, next) => {
    const senderId = ctx.from?.id;
    const msgType = ctx.message ? Object.keys(ctx.message).filter(k => ["text", "photo", "document", "animation", "video"].includes(k)).join(",") || "media" : (ctx.callbackQuery ? "callback" : "other");
    const preview = ctx.message?.text || ctx.message?.caption || (ctx.callbackQuery ? ctx.callbackQuery.data : "");
    console.log(`[TELEGRAM INCOMING] from ${senderId} (@${ctx.from?.username || "anon"}): type=${msgType} | "${preview}"`);
    if (senderId !== config.ownerId) {
        console.warn(`[SECURITY] Akses ditolak dari ID: ${senderId} (@${ctx.from?.username || "anonymous"})`);
        return ctx.reply("Akses ditolak: Bot privat khusus Super-Admin (Tuan Rahmat).");
    }
    return next();
});

// ==========================================
// 3. HELPER: INDIKATOR MENGETIK KONTINU (TYPING) & SESI CHAT
// ==========================================
const chatSessions = new Map(); // chatId -> { conversationId, lastActive }

function startContinuousTyping(telegram, chatId) {
    let active = true;
    const trigger = () => {
        if (!active) return;
        telegram.sendChatAction(chatId, "typing").catch(() => {});
    };
    trigger();
    const interval = setInterval(trigger, 4000);
    return () => {
        active = false;
        clearInterval(interval);
    };
}

// ==========================================
// 4. UI KEYBOARDS
// ==========================================
const removeKeyboard = Markup.removeKeyboard();

const statusInlineKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("Refresh Status", "btn_status"),
        Markup.button.callback("Ke PM2", "btn_switch_pm2")
    ],
    [
        Markup.button.callback("Bersihkan Cache RAM", "quick_clean_cache"),
        Markup.button.callback("Folder VPS", "btn_repos")
    ]
]);

const pm2InlineKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("Refresh PM2", "btn_pm2"),
        Markup.button.callback("Ke Status VPS", "btn_switch_status")
    ],
    [
        Markup.button.callback("$ pm2 status", "quick_sh_pm2"),
        Markup.button.callback("Log tg-bot", "quick_log_tgbot")
    ]
]);

const agenMenuKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("Cek Repositori & Git", "quick_agen_repo"),
        Markup.button.callback("Cek Port & Website", "quick_agen_ports")
    ],
    [
        Markup.button.callback("Analisis Error Log", "quick_agen_logs"),
        Markup.button.callback("Terminal Shell", "btn_terminal_menu")
    ]
]);

const terminalShortcutsKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("$ df -h", "quick_sh_df"),
        Markup.button.callback("$ free -m", "quick_sh_free")
    ],
    [
        Markup.button.callback("$ uptime", "quick_sh_uptime"),
        Markup.button.callback("$ pm2 status", "quick_sh_pm2")
    ],
    [
        Markup.button.callback("$ git status", "quick_sh_git"),
        Markup.button.callback("$ ss -tulpn", "quick_sh_ports")
    ]
]);

const repoInlineKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("Refresh Folder", "btn_repos"),
        Markup.button.callback("Status VPS", "btn_switch_status")
    ],
    [
        Markup.button.callback("ls -la My-portofolio", "quick_ls_porto"),
        Markup.button.callback("ls -la wa-agent-bot", "quick_ls_wabot")
    ]
]);

function makeCancelKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback("Batalkan Tugas", "cancel_active_task")]
    ]);
}

const welcomeMessage = (
    `<b>Agency DevOps Assistant</b>\n\n` +
    `Perintah & Akses Cepat:\n` +
    `• <code>.agen &lt;tugas&gt;</code> : Eksekusi tugas coding & DevOps otonom\n` +
    `• <code>.ai &lt;pertanyaan&gt;</code> : Tanya jawab teknis cepat\n` +
    `• <code>$ &lt;perintah&gt;</code> : Eksekusi perintah Linux shell VPS\n` +
    `• <code>.ping</code> / <code>.dns &lt;domain&gt;</code> : Utilitas jaringan & DNS\n` +
    `• <code>.9r &lt;subcommand&gt;</code> : Kontrol AI Gateway 9Router lokal\n` +
    `• <code>/get &lt;path&gt;</code> : Ambil & unduh berkas VPS ke obrolan\n` +
    `• Kirim atau reply foto/dokumen untuk dianalisis oleh AI agen.\n` +
    `• Tekan tombol menu <b>[/]</b> di samping kiri kolom input untuk daftar perintah lengkap.`
);

// ==========================================
// 5. COMMAND HANDLERS & NATIVE MENU
// ==========================================
bot.command(["start", "help", "panduan"], (ctx) => {
    ctx.reply(welcomeMessage, {
        parse_mode: "HTML",
        ...removeKeyboard
    });
});

bot.command(["get", "file", "download"], (ctx) => {
    const raw = ctx.message.text.replace(/^\/(get|file|download)\s*/i, "").trim();
    sendFileToUser(ctx, raw);
});

bot.command("menu", (ctx) => {
    ctx.reply(
        `<b>Menu Perintah Agency</b>\n\n` +
        `• <code>/status</code> : Status resource VPS (CPU, RAM, Disk)\n` +
        `• <code>/pm2</code> : Monitor proses layanan PM2\n` +
        `• <code>/sh &lt;cmd&gt;</code> : Eksekusi terminal shell\n` +
        `• <code>/repo</code> : Daftar repositori & folder VPS\n` +
        `• <code>/get &lt;path&gt;</code> : Ambil berkas dari VPS ke obrolan\n` +
        `• <code>/model</code> : Ganti & pilih engine model AI\n` +
        `• <code>/switch</code> : Manajemen akun Antigravity (AGY)\n` +
        `• <code>/bersih</code> : Bersihkan cache RAM sistem VPS\n` +
        `• <code>/batal</code> : Batalkan tugas agen berjalan\n\n` +
        `<i>Pilih perintah cepat lewat tombol <b>[/]</b> di samping kiri kolom input.</i>`,
        {
            parse_mode: "HTML",
            ...removeKeyboard
        }
    );
});

bot.command(["model", "models"], (ctx) => {
    const raw = ctx.message.text.replace(/^\/(model|models)\s*/i, "").trim();
    if (raw) {
        const newModel = setActiveModel(raw);
        return ctx.reply(`Model AI aktif diubah ke: <code>${escapeHtml(newModel)}</code>`, { parse_mode: "HTML" });
    }
    const { text, keyboard } = renderModelMessage();
    return ctx.reply(text, { parse_mode: "HTML", ...keyboard });
});

bot.command(["switch", "akun"], (ctx) => {
    const raw = ctx.message.text.replace(/^\/(switch|akun)\s*/i, "").trim();
    if (raw) {
        const res = switchAccount(raw);
        if (res.success) {
            const accName = res.account?.name || (typeof res.account === "string" ? res.account : "berhasil");
            const taskNotice = (activeAgentTask && activeAgentTask.isRunning)
                ? "\n\n<i>Catatan: Tugas agen yang sedang berjalan tetap menggunakan token saat ia dimulai. Akun baru ini akan aktif untuk tugas berikutnya atau setelah /batal.</i>"
                : "";
            return ctx.reply(`Akun AGY aktif beralih ke: <b>${escapeHtml(accName)}</b>${taskNotice}`, { parse_mode: "HTML" });
        }
        return ctx.reply(`Gagal beralih akun: ${escapeHtml(res.error || "Profil tidak ditemukan")}`);
    }
    const { text, keyboard } = renderSwitchMessage();
    const taskNotice = (activeAgentTask && activeAgentTask.isRunning)
        ? "\n\n<i>⚠️ Sedang ada tugas agen yang berjalan. Pergantian akun akan aktif untuk tugas berikutnya.</i>"
        : "";
    return ctx.reply(text + taskNotice, { parse_mode: "HTML", ...keyboard });
});

bot.command("status", (ctx) => {
    ctx.reply(getSystemStatus(), {
        parse_mode: "HTML",
        ...statusInlineKeyboard
    });
});

bot.command("pm2", (ctx) => {
    ctx.reply(getPm2List(), {
        parse_mode: "HTML",
        ...pm2InlineKeyboard
    });
});

bot.command("repo", (ctx) => {
    ctx.reply(getRepoList(), {
        parse_mode: "HTML",
        ...repoInlineKeyboard
    });
});

bot.command("bersih", (ctx) => {
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    const report = cleanSystemCache();
    stopTyping();
    ctx.reply(report, {
        parse_mode: "HTML",
        ...statusInlineKeyboard
    });
});

bot.command("batal", async (ctx) => {
    if (activeAgentTask && activeAgentTask.isRunning) {
        activeAgentTask.cancel();
        return ctx.reply("Tugas agen yang sedang berjalan berhasil dihentikan.");
    }
    return ctx.reply("Saat ini tidak ada tugas agen yang sedang berjalan.");
});

bot.command(["reset", "new"], (ctx) => {
    chatSessions.delete(ctx.chat.id);
    ctx.reply("Sesi percakapan obrolan berhasil di-reset. Pertanyaan berikutnya akan membuka sesi baru.", { parse_mode: "HTML" });
});

bot.command("sh", (ctx) => {
    const raw = ctx.message.text.replace(/^\/sh\s*/i, "").trim();
    if (!raw) {
        return ctx.reply("Masukkan perintah shell yang ingin dijalankan, contoh:\n<code>/sh pm2 status</code>", {
            parse_mode: "HTML",
            ...terminalShortcutsKeyboard
        });
    }
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell(raw, ctx, stopTyping);
});

// ==========================================
// 6. NATIVE REPLY KEYBOARD HEARS HANDLERS
// ==========================================
bot.hears(["Status VPS", "🖥️ Status VPS"], (ctx) => {
    ctx.reply(getSystemStatus(), {
        parse_mode: "HTML",
        ...statusInlineKeyboard
    });
});

bot.hears(["Monitor PM2", "📊 Monitor PM2"], (ctx) => {
    ctx.reply(getPm2List(), {
        parse_mode: "HTML",
        ...pm2InlineKeyboard
    });
});

bot.hears(["Tugas Agen", "⚡ Tugas Agen"], (ctx) => {
    ctx.reply(
        `<b>Mode Agen Otonom (.agen)</b>\n\n` +
        `Agency Agent dapat membaca, menganalisis, mengedit berkas, dan mengeksekusi instruksi di VPS secara otonom.\n\n` +
        `Cara Memulai:\n` +
        `<code>.agen &lt;instruksi tugas&gt;</code>\n\n` +
        `Atau gunakan opsi cepat di bawah:`,
        {
            parse_mode: "HTML",
            ...agenMenuKeyboard
        }
    );
});

bot.hears(["Tanya AI", "🤖 Tanya AI"], (ctx) => {
    ctx.reply(
        `<b>Tanya Jawab AI (.ai)</b>\n\n` +
        `Tanya jawab langsung untuk analisis konsep atau konsultasi teknis.\n\n` +
        `Format: <code>.ai &lt;pertanyaan&gt;</code> atau ketik langsung di chat.`,
        { parse_mode: "HTML" }
    );
});

bot.hears(["Terminal Shell", "💻 Terminal Shell"], (ctx) => {
    ctx.reply(
        `<b>Terminal Shell Linux</b>\n\n` +
        `Eksekusi perintah bash langsung di VPS.\n` +
        `Format: <code>$ &lt;perintah&gt;</code>\n\n` +
        `Shortcut perintah cepat:`,
        {
            parse_mode: "HTML",
            ...terminalShortcutsKeyboard
        }
    );
});

bot.hears(["Folder VPS", "📁 Folder VPS"], (ctx) => {
    ctx.reply(getRepoList(), {
        parse_mode: "HTML",
        ...repoInlineKeyboard
    });
});

bot.hears(["Bersihkan Cache", "🧹 Bersihkan Cache"], (ctx) => {
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    const report = cleanSystemCache();
    stopTyping();
    ctx.reply(report, {
        parse_mode: "HTML",
        ...statusInlineKeyboard
    });
});

bot.hears(["Panduan", "❓ Panduan"], (ctx) => {
    ctx.reply(welcomeMessage, {
        parse_mode: "HTML",
        ...removeKeyboard
    });
});

// ==========================================
// 7. INLINE BUTTON CALLBACKS
// ==========================================
bot.action("btn_status", async (ctx) => {
    await ctx.answerCbQuery("Memperbarui status VPS...").catch(() => {});
    try {
        await ctx.editMessageText(getSystemStatus(), {
            parse_mode: "HTML",
            ...statusInlineKeyboard
        });
    } catch (_) {
        ctx.reply(getSystemStatus(), { parse_mode: "HTML", ...statusInlineKeyboard });
    }
});

bot.action("btn_pm2", async (ctx) => {
    await ctx.answerCbQuery("Memperbarui daftar PM2...").catch(() => {});
    try {
        await ctx.editMessageText(getPm2List(), {
            parse_mode: "HTML",
            ...pm2InlineKeyboard
        });
    } catch (_) {
        ctx.reply(getPm2List(), { parse_mode: "HTML", ...pm2InlineKeyboard });
    }
});

bot.action("btn_switch_pm2", async (ctx) => {
    await ctx.answerCbQuery("Beralih ke PM2...").catch(() => {});
    try {
        await ctx.editMessageText(getPm2List(), {
            parse_mode: "HTML",
            ...pm2InlineKeyboard
        });
    } catch (_) {}
});

bot.action("btn_switch_status", async (ctx) => {
    await ctx.answerCbQuery("Beralih ke Status VPS...").catch(() => {});
    try {
        await ctx.editMessageText(getSystemStatus(), {
            parse_mode: "HTML",
            ...statusInlineKeyboard
        });
    } catch (_) {}
});

bot.action("btn_repos", async (ctx) => {
    await ctx.answerCbQuery("Membaca direktori proyek...").catch(() => {});
    try {
        await ctx.editMessageText(getRepoList(), {
            parse_mode: "HTML",
            ...repoInlineKeyboard
        });
    } catch (_) {
        ctx.reply(getRepoList(), { parse_mode: "HTML", ...repoInlineKeyboard });
    }
});

bot.action("quick_clean_cache", async (ctx) => {
    await ctx.answerCbQuery("Membersihkan cache RAM...").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    const report = cleanSystemCache();
    stopTyping();
    ctx.reply(report, { parse_mode: "HTML", ...statusInlineKeyboard });
});

bot.action("btn_terminal_menu", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    ctx.reply("<b>Pilih Shortcut Terminal Shell:</b>", {
        parse_mode: "HTML",
        ...terminalShortcutsKeyboard
    });
});

// Shortcut Cepat Terminal Callbacks
bot.action("quick_sh_df", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ df -h").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("df -h", ctx, stopTyping);
});

bot.action("quick_sh_free", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ free -m").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("free -m", ctx, stopTyping);
});

bot.action("quick_sh_uptime", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ uptime").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("uptime", ctx, stopTyping);
});

bot.action("quick_sh_pm2", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ pm2 status").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("pm2 status", ctx, stopTyping);
});

bot.action("quick_sh_git", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ git status").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("git status", ctx, stopTyping);
});

bot.action("quick_sh_ports", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ ss -tulpn").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("ss -tulpn", ctx, stopTyping);
});

bot.action("quick_ls_porto", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ ls -la My-portofolio").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("ls -la /home/rdev/My-portofolio", ctx, stopTyping);
});

bot.action("quick_ls_wabot", async (ctx) => {
    await ctx.answerCbQuery("Menjalankan: $ ls -la wa-agent-bot").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("ls -la /home/rdev/wa-agent-bot", ctx, stopTyping);
});

bot.action("quick_log_tgbot", async (ctx) => {
    await ctx.answerCbQuery("Membaca log tg-bot...").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    executeShell("tail -n 25 /home/rdev/.pm2/logs/tg-bot-out.log", ctx, stopTyping);
});

// Shortcut Cepat Menu Agen
bot.action("quick_agen_repo", async (ctx) => {
    await ctx.answerCbQuery("Memulai pengecekan repo via Agen...").catch(() => {});
    runAgentFlow(ctx, "Periksa status repositori git di /home/rdev dan jelaskan status branch serta perubahan terkini.");
});

bot.action("quick_agen_ports", async (ctx) => {
    await ctx.answerCbQuery("Memeriksa status website & port...").catch(() => {});
    runAgentFlow(ctx, "Periksa port yang terbuka di VPS dengan ss -tulpn dan cek ketersediaan website lokal/remote.");
});

bot.action("quick_agen_logs", async (ctx) => {
    await ctx.answerCbQuery("Menganalisis log VPS...").catch(() => {});
    runAgentFlow(ctx, "Periksa error log PM2 di /home/rdev/.pm2/logs dan berikan ringkasan jika ada issue.");
});

// Pembatalan Tugas Aktif
bot.action("cancel_active_task", async (ctx) => {
    await ctx.answerCbQuery("Membatalkan tugas...").catch(() => {});
    if (activeAgentTask && activeAgentTask.isRunning) {
        activeAgentTask.cancel();
        try {
            await ctx.editMessageText("Tugas agen dibatalkan oleh Tuan Rahmat.", { parse_mode: "HTML" });
        } catch (_) {}
    } else {
        ctx.reply("Tugas sudah selesai atau tidak ada yang aktif.");
    }
});

// Aksi Interaktif Menu Model: Pilih Rumpun / Kategori
bot.action(/^fam_model:(.+)$/, async (ctx) => {
    const famId = ctx.match[1];
    await ctx.answerCbQuery().catch(() => {});
    const { text, keyboard } = renderFamilyTiersMessage(famId);
    try {
        await ctx.editMessageText(text, { parse_mode: "HTML", ...keyboard });
    } catch (_) {}
});

// Aksi Interaktif Menu Model: Kembali ke Daftar Rumpun
bot.action("back_to_families", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { text, keyboard } = renderModelMessage();
    try {
        await ctx.editMessageText(text, { parse_mode: "HTML", ...keyboard });
    } catch (_) {}
});

// Aksi Interaktif Menu Model: Set Varian Model
bot.action(/^set_model:([^:]+)(?::([^:]+))?$/, async (ctx) => {
    const modelId = ctx.match[1];
    const famId = ctx.match[2];
    setActiveModel(modelId);
    await ctx.answerCbQuery(`Model diubah: ${modelId}`).catch(() => {});
    const { text, keyboard } = famId ? renderFamilyTiersMessage(famId) : renderModelMessage();
    try {
        await ctx.editMessageText(text, { parse_mode: "HTML", ...keyboard });
    } catch (_) {}
});

// Aksi Interaktif Menu Switch Akun AGY
bot.action(/^switch_acc:(.+)$/, async (ctx) => {
    const accName = ctx.match[1];
    const res = switchAccount(accName);
    if (res.success) {
        await ctx.answerCbQuery(`Beralih ke akun: ${accName}`).catch(() => {});
    } else {
        await ctx.answerCbQuery(`Gagal switch: ${res.error || "Unknown"}`).catch(() => {});
    }
    const { text, keyboard } = renderSwitchMessage();
    const taskNotice = (activeAgentTask && activeAgentTask.isRunning)
        ? "\n\n<i>⚠️ Sedang ada tugas agen yang berjalan. Pergantian akun akan aktif untuk tugas berikutnya.</i>"
        : "";
    try {
        await ctx.editMessageText(text + taskNotice, { parse_mode: "HTML", ...keyboard });
    } catch (_) {}
});

// ==========================================
// 7.5. PEMBANTU RANTAI KONTEKS REPLY (MULTI-LEVEL)
// ==========================================
/**
 * Membaca rantai balasan (reply chain) ke atas (2-3 tingkat)
 * Urutan: Pesan paling lama -> ... -> Pesan saat ini
 * Format:
 * [Riwayat Percakapan Terkait]:
 * - Tuan Rahmat: <teks>
 * - Agency (AI): <teks>
 * - Tuan Rahmat (saat ini): <teks>
 */
function buildReplyContextChain(ctx, maxDepth = 3) {
    const chain = [];
    let current = ctx.message;
    let depth = 0;

    while (current && depth < maxDepth) {
        const isBot = Boolean(current.from && current.from.is_bot);
        const sender = isBot ? "Agency (AI)" : (current.from?.first_name || "Tuan Rahmat");
        const rawText = (current.text || current.caption || "").trim();

        if (rawText) {
            chain.unshift({ sender, text: rawText });
        }

        current = current.reply_to_message;
        depth++;
    }

    if (chain.length <= 1) {
        return null;
    }

    const contextFormatted = chain
        .map((item, idx) => {
            const isLast = idx === chain.length - 1;
            const label = isLast ? `${item.sender} (Pesan Terkini)` : item.sender;
            return `• ${label}:\n"${item.text}"`;
        })
        .join("\n\n");

    return (
        `[RIWAYAT PESAN TERKAIT / REPLY CHAIN (URUTAN DARI ATAS KE BAWAH)]:\n` +
        `${contextFormatted}\n\n` +
        `Gunakan riwayat percakapan di atas sebagai konteks utama untuk memahami dan menjawab pesan terkini.`
    );
}

// ==========================================
// 8. FLOW EKSEKUSI AGEN DENGAN LIVE PROGRES
// ==========================================
async function runAgentFlow(ctx, taskPrompt) {
    const chatId = ctx.chat.id;
    const targetMsgId = ctx.message?.message_id;

    if (activeAgentTask && activeAgentTask.isRunning) {
        return ctx.reply(
            "⚠️ <b>Ada tugas agen yang sedang berjalan saat ini.</b>\n\n" +
            "Silakan tunggu hingga tugas selesai, atau ketik <code>/batal</code> (atau tekan tombol Batalkan) untuk menghentikannya sebelum memulai tugas baru.",
            { parse_mode: "HTML", reply_to_message_id: targetMsgId }
        );
    }

    const startTime = Date.now();
    const steps = [];
    let statusMsg = null;
    let lastEditTime = 0;
    let pendingEditTimer = null;
    let isTaskFinished = false;

    const existingSession = chatSessions.get(chatId);
    const isResuming = Boolean(existingSession && existingSession.conversationId);
    const conversationId = existingSession?.conversationId || null;

    // 1. Jalankan indikator mengetik kontinu di header obrolan Telegram
    const stopTyping = startContinuousTyping(ctx.telegram, chatId);

    // 2. Kirim Bubble Status Awal (Format ramping & presisi)
    try {
        statusMsg = await ctx.reply(
            `<b>[Agent Task]</b> <code>[00] Inisialisasi...</code> (0s)`,
            {
                parse_mode: "HTML",
                reply_to_message_id: targetMsgId,
                ...makeCancelKeyboard()
            }
        );
    } catch (initErr) {
        console.error("Gagal mengirim status awal:", initErr.message);
    }

    // 3. Throttled update untuk Telegram editMessageText (minimal 1.2 detik jeda)
    const updateProgressBubble = async () => {
        if (isTaskFinished || !statusMsg) return;
        lastEditTime = Date.now();
        const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
        const currentStep = steps[steps.length - 1] || "Memproses...";

        const bubbleHtml =
            `<b>[Agent Task]</b> <code>${escapeHtml(currentStep)}</code> (${elapsedSec}s)`;

        try {
            await ctx.telegram.editMessageText(
                chatId,
                statusMsg.message_id,
                undefined,
                bubbleHtml,
                {
                    parse_mode: "HTML",
                    ...makeCancelKeyboard()
                }
            );
        } catch (editErr) {
            // Abaikan rate-limit atau modifikasi teks serupa
        }
    };

    const onStep = (stepText) => {
        steps.push(stepText);
        const now = Date.now();
        if (now - lastEditTime >= 1200) {
            updateProgressBubble();
        } else if (!pendingEditTimer) {
            pendingEditTimer = setTimeout(() => {
                pendingEditTimer = null;
                updateProgressBubble();
            }, 1200 - (now - lastEditTime));
        }
    };

    // Objek pelacak tugas
    const currentTaskHandle = {
        isRunning: true,
        cancel: () => {}
    };
    activeAgentTask = currentTaskHandle;

    try {
        const taskRunner = runAgyTask(taskPrompt, {
            effort: "medium",
            timeoutMs: 120 * 60 * 1000,
            conversationId,
            isResuming,
            onStep,
            onChild: (child) => {
                currentTaskHandle.cancel = () => {
                    currentTaskHandle.isRunning = false;
                    try { child.kill("SIGTERM"); } catch (_) {}
                    setTimeout(() => { try { child.kill("SIGKILL"); } catch (_) {} }, 1500);
                };
            }
        });

        const resultObj = await taskRunner;
        const result = (resultObj.text || String(resultObj)).trim();
        if (resultObj.conversationId) {
            chatSessions.set(chatId, {
                conversationId: resultObj.conversationId,
                lastActive: Date.now()
            });
        }

        isTaskFinished = true;
        currentTaskHandle.isRunning = false;
        if (pendingEditTimer) clearTimeout(pendingEditTimer);
        stopTyping();

        // 1. Hapus bubble status progres sementara
        if (statusMsg) {
            try {
                await ctx.telegram.deleteMessage(chatId, statusMsg.message_id);
            } catch (delErr) {
                console.error("Gagal menghapus status bubble:", delErr.message);
            }
        }

        // 2. Format hasil ke HTML Telegram yang rapi dan aman
        const formattedHtml = markdownToTelegramHtml(result);

        if (formattedHtml.length <= 3500) {
            await ctx.reply(formattedHtml, {
                parse_mode: "HTML",
                reply_to_message_id: targetMsgId
            }).catch(async () => {
                // Fallback jika ada tag HTML invalid
                await ctx.reply(result, { reply_to_message_id: targetMsgId });
            });
        } else {
            const tempFile = path.join("/tmp", `task_res_${Date.now()}.txt`);
            fs.writeFileSync(tempFile, result);
            await ctx.replyWithDocument({ source: tempFile, filename: "output_tugas.txt" }, {
                caption: `Output lengkap (${result.length} karakter)`,
                reply_to_message_id: targetMsgId
            });
            try { fs.unlinkSync(tempFile); } catch (_) {}
        }
    } catch (err) {
        isTaskFinished = true;
        currentTaskHandle.isRunning = false;
        if (pendingEditTimer) clearTimeout(pendingEditTimer);
        stopTyping();
        if (isResuming) {
            chatSessions.delete(chatId);
        }

        if (statusMsg) {
            try {
                await ctx.telegram.deleteMessage(chatId, statusMsg.message_id);
            } catch (_) {}
        }
        await ctx.reply(`Error tugas: ${err.message}`, { reply_to_message_id: targetMsgId });
    } finally {
        activeAgentTask = null;
    }
}

// ==========================================
// 9. HANDLER PESAN TEKS & SMART ROUTER
// ==========================================
bot.on("text", async (ctx) => {
    const text = (ctx.message.text || "").trim();
    if (!text) return;

    // Intercept jika pesan teks ini me-reply Foto atau Dokumen
    const isMediaReply = await handleReplyToMedia(ctx, runAgentFlow);
    if (isMediaReply) return;

    // Intercept Utilitas Ping & DNS
    if (text === ".ping" || text === "/ping" || text.toLowerCase() === "ping") {
        return handlePing(ctx);
    }
    if (text.startsWith(".dns ") || text.startsWith("/dns ")) {
        const domain = text.replace(/^\.(dns)\s*/i, "").replace(/^\/dns\s*/i, "").trim();
        return handleDns(ctx, domain);
    }

    // Intercept 9Router Command (.9r, .9router)
    if (text === ".9r" || text === ".9router" || /^(\.9r|\.9router)\s+/i.test(text)) {
        const subCmd = text.replace(/^(\.9r|\.9router)\s*/i, "").trim();
        return handleNineRouterCommand(ctx, subCmd);
    }

    // Intercept Perintah Pengambilan / Pengiriman Berkas (.get, .file, kirim file)
    if (
        text.startsWith(".get ") ||
        text.startsWith(".file ") ||
        /^kirim\s+file\s+/i.test(text)
    ) {
        const filePath = text.replace(/^(\.get|\.file|kirim\s+file)\s+/i, "").trim();
        return sendFileToUser(ctx, filePath);
    }

    // Intercept Perintah Menu Model (Bubble Chat Interaktif)
    if (
        text === "model" ||
        text === ".model" ||
        text === "models" ||
        text === ".models" ||
        /^(\.model|model|models|\.models)\s+/i.test(text)
    ) {
        const rawArg = text.replace(/^(\.model|model|models|\.models)\s*/i, "").trim();
        if (rawArg) {
            const newModel = setActiveModel(rawArg);
            return ctx.reply(`Model AI aktif diubah ke: <code>${escapeHtml(newModel)}</code>`, { parse_mode: "HTML" });
        }
        const { text: msgText, keyboard } = renderModelMessage();
        return ctx.reply(msgText, { parse_mode: "HTML", ...keyboard });
    }

    // Intercept Perintah Menu Switch Akun (Bubble Chat Interaktif)
    if (
        text === "switch" ||
        text === ".switch" ||
        text === "akun" ||
        text === ".akun" ||
        /^(\.switch|switch|\.akun|akun|ganti\s+akun)\s+/i.test(text)
    ) {
        const rawArg = text.replace(/^(\.switch|switch|\.akun|akun|ganti\s+akun)\s*/i, "").trim();
        if (rawArg) {
            const res = switchAccount(rawArg);
            if (res.success) {
                const accName = res.account?.name || (typeof res.account === "string" ? res.account : "berhasil");
                const taskNotice = (activeAgentTask && activeAgentTask.isRunning)
                    ? "\n\n<i>Catatan: Tugas agen yang sedang berjalan tetap menggunakan token saat ia dimulai. Akun baru ini akan aktif untuk tugas berikutnya atau setelah /batal.</i>"
                    : "";
                return ctx.reply(`Akun AGY aktif beralih ke: <b>${escapeHtml(accName)}</b>${taskNotice}`, { parse_mode: "HTML" });
            }
            return ctx.reply(`Gagal beralih akun: ${escapeHtml(res.error || "Profil tidak ditemukan")}`);
        }
        const { text: msgText, keyboard } = renderSwitchMessage();
        const taskNotice = (activeAgentTask && activeAgentTask.isRunning)
            ? "\n\n<i>⚠️ Sedang ada tugas agen yang berjalan. Pergantian akun akan aktif untuk tugas berikutnya.</i>"
            : "";
        return ctx.reply(msgText + taskNotice, { parse_mode: "HTML", ...keyboard });
    }

    // A. Intercept Shell Terminal Command
    // Format: $ cmd, > cmd, .sh cmd, .bash cmd, pm2 cmd, /sh cmd
    if (
        text.startsWith("$") ||
        text.startsWith(">") ||
        text.startsWith(".sh ") ||
        text.startsWith(".bash ") ||
        /^pm2\s+/i.test(text)
    ) {
        let cleanCmd = text
            .replace(/^[\$>]\s*/i, "")
            .replace(/^\.(sh|bash)\s*/i, "")
            .trim();

        if (!cleanCmd) {
            return ctx.reply("Masukkan perintah shell yang ingin dijalankan, contoh:\n<code>$ pm2 status</code>", { parse_mode: "HTML" });
        }

        const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
        return executeShell(cleanCmd, ctx, stopTyping);
    }

    // B. Intercept Status & Monitoring Cepat
    if (text === ".status" || text === ".top" || text === ".free" || text === ".df") {
        return ctx.reply(getSystemStatus(), { parse_mode: "HTML", ...statusInlineKeyboard });
    }
    if (text === ".pm2") {
        return ctx.reply(getPm2List(), { parse_mode: "HTML", ...pm2InlineKeyboard });
    }
    if (text === ".repo" || text === ".folder") {
        return ctx.reply(getRepoList(), { parse_mode: "HTML", ...repoInlineKeyboard });
    }
    if (text === ".bersih") {
        const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
        const report = cleanSystemCache();
        stopTyping();
        return ctx.reply(report, { parse_mode: "HTML", ...statusInlineKeyboard });
    }

    // C. Klasifikasi Intent Cerdas Menggunakan AIRouter
    let explicitCommand = null;
    let cleanPrompt = text;

    if (text === ".agen" || text === "/agen") {
        return ctx.reply(
            `<b>Mode Agen Otonom (.agen)</b>\n\n` +
            `Agency Agent siap mengeksekusi instruksi koding & DevOps di VPS.\n\n` +
            `Gunakan format:\n` +
            `<code>.agen &lt;instruksi tugas&gt;</code>\n\n` +
            `Contoh:\n` +
            `• <code>.agen periksa error log pm2</code>\n` +
            `• <code>.agen hapus akun duplikat di config</code>`,
            { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id, ...agenMenuKeyboard }
        );
    }

    if (text.startsWith(".agen ") || text.startsWith("/agen ") || text.startsWith(".task ")) {
        explicitCommand = "agen";
        cleanPrompt = text.replace(/^\.(agen|task)\s*/i, "").replace(/^\/agen\s*/i, "").trim();
    } else if (text.startsWith(".ai ") || text.startsWith("/ai ") || text.startsWith(".chat ")) {
        explicitCommand = "ai";
        cleanPrompt = text.replace(/^\.(ai|chat|fast)\s*/i, "").replace(/^\/ai\s*/i, "").trim();
    }

    const route = aiRouter.classify(cleanPrompt, explicitCommand);

    // Sisipkan Rantai Konteks Reply (Multi-Level: Aku -> Kamu -> Aku) jika ada
    const replyChainContext = buildReplyContextChain(ctx, 3);
    const finalPromptWithContext = replyChainContext
        ? `${replyChainContext}\n\n[Instruksi/Pesan Baru]:\n${cleanPrompt}`
        : cleanPrompt;

    // D. Rute Mode Agen (Otonom, DevOps, Coding, Step Progress [01], Typing Kontinu)
    if (route.mode === "agen") {
        if (!cleanPrompt) {
            return ctx.reply("Sertakan tugas yang ingin dikerjakan oleh agen, contoh:\n<code>.agen periksa status repositori git</code>", { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
        }
        // Eksekusi task di background agar polling loop Telegraf TIDAK terblokir
        runAgentFlow(ctx, finalPromptWithContext).catch((err) => {
            console.error("[AGENT FLOW ERR]", err);
        });
        return;
    }

    // E. Rute Mode Cepat (Fast AI Chat dengan Typing Kontinu)
    if (!cleanPrompt) {
        return ctx.reply("Sertakan pertanyaan atau pesan untuk AI.", { reply_to_message_id: ctx.message.message_id });
    }

    const chatId = ctx.chat.id;
    const existingSession = chatSessions.get(chatId);
    const isResuming = Boolean(existingSession && existingSession.conversationId);
    const conversationId = existingSession?.conversationId || null;

    const stopTyping = startContinuousTyping(ctx.telegram, chatId);

    // Jalankan chat AI di background tanpa menahan polling update Telegraf
    (async () => {
        try {
            const resultObj = await runAgyTask(finalPromptWithContext, {
                effort: "low",
                timeoutMs: 60 * 60 * 1000,
                conversationId,
                isResuming
            });
            stopTyping();

            if (resultObj.conversationId) {
                chatSessions.set(chatId, {
                    conversationId: resultObj.conversationId,
                    lastActive: Date.now()
                });
            }

            const reply = (resultObj.text || String(resultObj)).trim();
            const formattedHtml = markdownToTelegramHtml(reply);

            if (formattedHtml.length > 3500) {
                const chunks = formattedHtml.match(/[\s\S]{1,3500}/g) || [formattedHtml];
                for (const chunk of chunks) {
                    await ctx.reply(chunk, { parse_mode: "HTML" }).catch(async () => {
                        await ctx.reply(chunk);
                    });
                }
            } else {
                await ctx.reply(formattedHtml, {
                    parse_mode: "HTML",
                    reply_to_message_id: ctx.message.message_id
                }).catch(async () => {
                    await ctx.reply(reply, { reply_to_message_id: ctx.message.message_id });
                });
            }
        } catch (err) {
            stopTyping();
            if (isResuming) {
                chatSessions.delete(chatId);
            }
            await ctx.reply(`Error: ${err.message}`, { reply_to_message_id: ctx.message.message_id });
        }
    })().catch((err) => {
        console.error("[FAST AI CHAT ERR]", err);
    });
});

// Handler Foto Masuk (dengan atau tanpa caption)
bot.on("photo", async (ctx) => {
    handlePhotoMessage(ctx, runAgentFlow).catch((err) => {
        console.error("[PHOTO HANDLER ERR]", err);
    });
});

// Handler Animasi (GIF) Masuk (dengan atau tanpa caption)
bot.on("animation", async (ctx) => {
    handleAnimationOrVideoMessage(ctx, runAgentFlow).catch((err) => {
        console.error("[ANIMATION HANDLER ERR]", err);
    });
});

// Handler Video Masuk (dengan atau tanpa caption)
bot.on("video", async (ctx) => {
    handleAnimationOrVideoMessage(ctx, runAgentFlow).catch((err) => {
        console.error("[VIDEO HANDLER ERR]", err);
    });
});

// Handler Dokumen / Berkas Masuk (dengan atau tanpa caption)
bot.on("document", async (ctx) => {
    handleDocumentMessage(ctx, runAgentFlow).catch((err) => {
        console.error("[DOCUMENT HANDLER ERR]", err);
    });
});

// ==========================================
// 10. PELUNCURAN BOT & REGISTRASI MENU NATIVE
// ==========================================
bot.launch().then(async () => {
    console.log(`[TELEGRAM] Bot ${config.botName} (@agency_rdev_bot) aktif dan online.`);

    // Registrasi menu native Telegram command (tombol [/] di pojok kiri bawah)
    try {
        await bot.telegram.setMyCommands([
            { command: "menu", description: "Buka menu navigasi" },
            { command: "status", description: "Status resource VPS (CPU, RAM, Disk)" },
            { command: "pm2", description: "Status & proses layanan PM2" },
            { command: "agen", description: "Jalankan tugas coding & DevOps otonom" },
            { command: "ai", description: "Tanya jawab cepat AI" },
            { command: "model", description: "Pilih & ganti engine model AI" },
            { command: "switch", description: "Manajemen & switch akun Antigravity" },
            { command: "reset", description: "Reset sesi percakapan obrolan" },
            { command: "get", description: "Ambil berkas dari VPS ke obrolan" },
            { command: "sh", description: "Eksekusi perintah Linux shell" },
            { command: "repo", description: "Daftar repositori & folder VPS" },
            { command: "bersih", description: "Bersihkan cache RAM sistem VPS" },
            { command: "batal", description: "Batalkan tugas agen berjalan" },
            { command: "help", description: "Panduan & bantuan penggunaan" }
        ]);

        await bot.telegram.setChatMenuButton({
            menu_button: { type: "commands" }
        }).catch(() => {});

        console.log("[TELEGRAM] Native commands menu berhasil didaftarkan ke Telegram API.");
    } catch (cmdErr) {
        console.error("[TELEGRAM] Gagal mendaftarkan native commands:", cmdErr.message);
    }
}).catch((err) => {
    console.error("[TELEGRAM ERROR] Gagal meluncurkan bot:", err);
});

// Graceful stop
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
