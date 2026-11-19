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
const {
    scanPendingProjects,
    registerPendingProject,
    removePendingProject,
    renderPendingMessage,
    savePendingSession,
    getPendingSession,
    pushPendingProject
} = require("./tools/pendingManager");
const { processTourl, startCdnCleanupJob } = require("./tools/cdnUploader");

// Agen HTTPS forced IPv4 agar tidak hang/timeout akibat IPv6 unreachable
const agent = new https.Agent({ family: 4, keepAlive: true });
const bot = new Telegraf(config.botToken, {
    telegram: { agent },
    handlerTimeout: Infinity
});

// Global state untuk melacak tugas agen & obrolan yang sedang berjalan (Multi-Task Map)
const activeAgentTasks = new Map(); // taskId -> taskHandle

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
const chatSessions = new Map(); // chatId -> { conversationId, lastActive } (VPS 1 Fast Chat)
const agentSessions = new Map(); // chatId -> { conversationId, lastActive } (VPS 2 Heavy Worker)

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

const mainMenuKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("Model AI", "btn_open_model"),
        Markup.button.callback("Switch Akun", "btn_open_switch")
    ],
    [
        Markup.button.callback("Status VPS", "btn_switch_status"),
        Markup.button.callback("Proses PM2", "btn_switch_pm2")
    ],
    [
        Markup.button.callback("Folder VPS", "btn_repos"),
        Markup.button.callback("Bersihkan Cache RAM", "quick_clean_cache")
    ]
]);

function getMainMenuContent() {
    const activeModel = getActiveModel();
    const activeAcc = getActiveAccountName();
    const text = (
        `<b>MENU KONTROL AGENCY VPS</b>\n\n` +
        `<blockquote>` +
        `Model AI Aktif : <code>${escapeHtml(activeModel)}</code>\n` +
        `Akun AGY Aktif : <code>${escapeHtml(activeAcc)}</code>` +
        `</blockquote>\n\n` +
        `• Tekan <b>Model AI</b> untuk langsung memilih & mengganti engine AI\n` +
        `• Tekan <b>Switch Akun</b> untuk beralih profil akun AGY\n` +
        `• Tekan <b>Status VPS / PM2</b> untuk memantau performa sistem\n\n` +
        `Pilih tombol navigasi di bawah:`
    );
    return { text, keyboard: mainMenuKeyboard };
}

const statusInlineKeyboard = Markup.inlineKeyboard([
    [
        Markup.button.callback("📸 Canvas Report (Dual-VPS)", "btn_canvas_report"),
        Markup.button.callback("Refresh Status", "btn_status")
    ],
    [
        Markup.button.callback("Ke PM2", "btn_switch_pm2"),
        Markup.button.callback("Bersihkan Cache", "quick_clean_cache")
    ],
    [
        Markup.button.callback("Folder VPS", "btn_repos"),
        Markup.button.callback("Model AI", "btn_open_model")
    ],
    [
        Markup.button.callback("« Menu Utama", "btn_open_menu")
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
    ],
    [
        Markup.button.callback("Model AI", "btn_open_model"),
        Markup.button.callback("« Menu Utama", "btn_open_menu")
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

function makeCancelKeyboard(taskId = null) {
    const cbData = taskId ? `cancel_task:${taskId}` : "cancel_active_task";
    return Markup.inlineKeyboard([
        [Markup.button.callback("Batalkan Tugas", cbData)]
    ]);
}

const welcomeMessage = (
    `<b>Agency DevOps Assistant</b>\n\n` +
    `Perintah & Akses Cepat:\n` +
    `• <code>.agen &lt;tugas&gt;</code> : Eksekusi tugas coding & DevOps otonom (paralel)\n` +
    `• <code>.ai &lt;pertanyaan&gt;</code> : Tanya jawab teknis cepat\n` +
    `• <code>.tasks</code> / <code>/tasks</code> : Pantau tugas & proyek yang sedang berjalan\n` +
    `• <code>/pending &lt;project&gt; | &lt;deskripsi&gt;</code> : Input catatan project sebelum push\n` +
    `• <code>/pending list</code> : Daftar project belum push &amp; reply angka untuk push\n` +
    `• <code>.tourl</code> (reply/caption foto) : Buat URL gambar CDN (auto-hapus 1h)\n` +
    `• <code>$ &lt;perintah&gt;</code> : Eksekusi perintah Linux shell VPS\n` +
    `• <code>.ping</code> / <code>.dns &lt;domain&gt;</code> : Utilitas jaringan & DNS\n` +
    `• <code>.9r &lt;subcommand&gt;</code> : Kontrol AI Gateway 9Router lokal\n` +
    `• <code>/get &lt;path&gt;</code> : Ambil &amp; unduh berkas VPS ke obrolan\n` +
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
    const { text, keyboard } = getMainMenuContent();
    ctx.reply(text, {
        parse_mode: "HTML",
        ...keyboard
    });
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
            const taskNotice = (activeAgentTasks.size > 0)
                ? "\n\n<i>Catatan: Tugas agen yang sedang berjalan tetap menggunakan token saat ia dimulai. Akun baru ini akan aktif untuk tugas berikutnya atau setelah /batal.</i>"
                : "";
            return ctx.reply(`Akun AGY aktif beralih ke: <b>${escapeHtml(accName)}</b>${taskNotice}`, { parse_mode: "HTML" });
        }
        return ctx.reply(`Gagal beralih akun: ${escapeHtml(res.error || "Profil tidak ditemukan")}`);
    }
    const { text, keyboard } = renderSwitchMessage();
    const taskNotice = (activeAgentTasks.size > 0)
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

bot.command(["canvas", "report", "vps2"], async (ctx) => {
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    try {
        const { execSync } = require("child_process");
        execSync("/home/rdev/.local/bin/generate-system-report", { timeout: 15000 });
        stopTyping();
        await ctx.replyWithPhoto(
            { source: "/tmp/system_report.png" },
            {
                caption: "<b>Laporan Visual Kanvas Multi-VPS:</b>\n• VPS-1 (Gateway) & VPS-2 (Compute Node)\n• Status Kuota AI & Layanan PM2",
                parse_mode: "HTML",
                ...statusInlineKeyboard
            }
        );
    } catch (e) {
        stopTyping();
        ctx.reply("Gagal menghasilkan canvas report: " + escapeHtml(e.message));
    }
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

async function sendPendingList(ctx) {
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    const items = scanPendingProjects(config.defaultCwd || "/home/rdev");
    stopTyping();
    const msgText = renderPendingMessage(items);
    const sent = await ctx.reply(msgText, { parse_mode: "HTML" });
    if (items.length > 0 && sent && sent.message_id) {
        savePendingSession(ctx.chat.id, sent.message_id, items);
    }
}

async function handlePendingCommand(ctx, rawArg = "") {
    const arg = (rawArg || "").trim();
    if (!arg) {
        return ctx.reply(
            `<b>Manajemen Pending Push (/pending)</b>\n\n` +
            `• Input / update deskripsi project:\n` +
            `  <code>/pending &lt;nama_project&gt; | &lt;deskripsi perubahan&gt;</code>\n` +
            `• Lihat daftar project belum push:\n` +
            `  <code>/pending list</code>\n` +
            `• Hapus catatan manual:\n` +
            `  <code>/pending hapus &lt;nama_project&gt;</code>`,
            {
                parse_mode: "HTML",
                ...Markup.inlineKeyboard([
                    [Markup.button.callback("Lihat Daftar Pending (/pending list)", "btn_pending_list")]
                ])
            }
        );
    }

    if (/^(list|ls|daftar|all)$/i.test(arg)) {
        return sendPendingList(ctx);
    }

    const delMatch = arg.match(/^(?:del|delete|hapus|rm)\s+(.+)$/i);
    if (delMatch) {
        const res = removePendingProject(delMatch[1]);
        if (res.ok) {
            return ctx.reply(`Catatan pending untuk <b>${escapeHtml(res.name)}</b> dihapus.`, { parse_mode: "HTML" });
        }
        return ctx.reply(res.error, { parse_mode: "HTML" });
    }

    const res = registerPendingProject(arg, config.defaultCwd || "/home/rdev");
    if (!res.ok) {
        return ctx.reply(res.error, { parse_mode: "HTML" });
    }
    return ctx.reply(
        `Tersimpan ke daftar pending:\n` +
        `• Project: <b>${escapeHtml(res.name)}</b>\n` +
        `• Perubahan: ${escapeHtml(res.description)}\n\n` +
        `<i>Ketik <code>/pending list</code> untuk melihat seluruh antrean push.</i>`,
        {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
                [Markup.button.callback("Lihat Daftar Pending", "btn_pending_list")]
            ])
        }
    );
}

function renderActiveTasksMessage() {
    if (!activeAgentTasks || activeAgentTasks.size === 0) {
        return "Tidak ada tugas agen atau proyek yang sedang berjalan saat ini.";
    }
    const lines = ["<b>DAFTAR PEKERJAAN / PROJEK AKTIF:</b>\n"];
    let idx = 1;
    for (const [, t] of activeAgentTasks.entries()) {
        const elapsed = t.startTime ? Math.floor((Date.now() - t.startTime) / 1000) : 0;
        const promptSnippet = t.prompt ? escapeHtml(t.prompt.substring(0, 80)) : "(obrolan AI)";
        const label = t.type === "fast_ai" ? "Fast AI" : "Agent Task";
        lines.push(`<b>${idx}. [${label}]</b> (${elapsed}s)\n<code>${promptSnippet}${t.prompt && t.prompt.length > 80 ? "..." : ""}</code>`);
        idx++;
    }
    lines.push("\n<i>Ketik <code>/batal</code> untuk membatalkan seluruh tugas aktif.</i>");
    return lines.join("\n");
}

function handleTourlMessage(ctx) {
    const replyMsg = ctx.message?.reply_to_message;
    if (replyMsg) {
        if (replyMsg.photo && replyMsg.photo.length > 0) {
            const photo = replyMsg.photo[replyMsg.photo.length - 1];
            return processTourl(ctx, photo.file_id, "jpg");
        }
        if (replyMsg.document) {
            const doc = replyMsg.document;
            const mime = (doc.mime_type || "").toLowerCase();
            const fileName = (doc.file_name || "").toLowerCase();
            const isImage = mime.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(fileName);
            if (isImage) {
                const ext = path.extname(fileName).replace(".", "") || "jpg";
                return processTourl(ctx, doc.file_id, ext);
            }
            return ctx.reply("⚠️ Berkas yang dibalas bukan gambar. Fitur .tourl saat ini khusus untuk gambar (JPG, PNG, WEBP, GIF).", { reply_to_message_id: ctx.message.message_id });
        }
        return ctx.reply("⚠️ Pesan yang dibalas bukan gambar. Silakan balas foto atau kirim foto dengan caption <code>.tourl</code>.", { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
    }
    return ctx.reply(
        `<b>PANDUAN FITUR .TOURL (CDN 1 JAM)</b>\n\n` +
        `Cara menggunakan:\n` +
        `• Kirim foto/gambar langsung dengan caption <code>.tourl</code>\n` +
        `• Atau balas (reply) foto/gambar di chat dengan mengetik <code>.tourl</code>\n\n` +
        `<i>Tautan publik akan otomatis dibuat di CDN VPS 2 dan kedaluwarsa setelah 1 jam.</i>`,
        { parse_mode: "HTML", reply_to_message_id: ctx.message?.message_id }
    );
}

bot.command("pending", (ctx) => {
    const rawArg = ctx.message.text.replace(/^\/pending\s*/i, "").trim();
    return handlePendingCommand(ctx, rawArg);
});

bot.command(["tasks", "projects", "projek", "tugas", "aktif"], (ctx) => {
    return ctx.reply(renderActiveTasksMessage(), { parse_mode: "HTML" });
});

bot.command(["tourl", "url"], (ctx) => {
    return handleTourlMessage(ctx);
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

/**
 * Handler terpusat untuk membatalkan tugas agen atau obrolan AI yang sedang berjalan
 */
async function handleCancelTask(ctx = null, source = "command", targetTaskId = null) {
    let wasRunning = false;
    let taskType = "agen";

    if (targetTaskId && activeAgentTasks.has(targetTaskId)) {
        wasRunning = true;
        const task = activeAgentTasks.get(targetTaskId);
        taskType = task.type || "agen";
        task.isCancelled = true;
        task.isRunning = false;

        if (typeof task.cancel === "function") {
            try {
                task.cancel();
            } catch (cErr) {
                console.error("[CANCEL TASK ERR]", cErr);
            }
        }

        if (task.statusMsg && task.chatId) {
            try {
                await bot.telegram.editMessageText(
                    task.chatId,
                    task.statusMsg.message_id,
                    undefined,
                    "🛑 <b>Tugas agen dibatalkan oleh Tuan Rahmat.</b>",
                    { parse_mode: "HTML" }
                );
            } catch (_) {}
        }
        activeAgentTasks.delete(targetTaskId);
    } else if (activeAgentTasks.size > 0) {
        wasRunning = true;
        for (const [, task] of activeAgentTasks.entries()) {
            taskType = task.type || "agen";
            task.isCancelled = true;
            task.isRunning = false;

            if (typeof task.cancel === "function") {
                try {
                    task.cancel();
                } catch (cErr) {
                    console.error("[CANCEL TASK ERR]", cErr);
                }
            }

            if (task.statusMsg && task.chatId) {
                try {
                    await bot.telegram.editMessageText(
                        task.chatId,
                        task.statusMsg.message_id,
                        undefined,
                        "🛑 <b>Tugas agen dibatalkan oleh Tuan Rahmat.</b>",
                        { parse_mode: "HTML" }
                    );
                } catch (_) {}
            }
        }
        activeAgentTasks.clear();
    }

    // Safeguard: bersihkan proses child langsung hanya saat cancel global (bukan per-task)
    let cleanedPids = 0;
    if (!targetTaskId) {
        try {
            const { execSync } = require("child_process");
            const out = execSync(`pgrep -P ${process.pid}`, { encoding: "utf8" }).trim();
            if (out) {
                const pids = out.split(/\s+/).filter(Boolean);
                for (const p of pids) {
                    const pidNum = parseInt(p, 10);
                    if (!isNaN(pidNum) && pidNum > 0) {
                        try { process.kill(-pidNum, "SIGKILL"); cleanedPids++; } catch (_) {
                            try { process.kill(pidNum, "SIGKILL"); cleanedPids++; } catch (_) {}
                        }
                    }
                }
            }
        } catch (_) {}
    }

    if (!ctx) return wasRunning;

    const typeLabel = taskType === "fast_ai" ? "obrolan AI" : "agen";

    if (wasRunning || cleanedPids > 0) {
        const cancelMsg = `🛑 <b>Tugas ${typeLabel} yang sedang berjalan berhasil dihentikan.</b>`;
        if (source === "callback") {
            try {
                await ctx.editMessageText(cancelMsg, { parse_mode: "HTML" });
            } catch (_) {
                await ctx.reply(cancelMsg, { parse_mode: "HTML" });
            }
        } else {
            await ctx.reply(cancelMsg, { parse_mode: "HTML", reply_to_message_id: ctx.message?.message_id });
        }
    } else {
        const noTaskMsg = "Saat ini tidak ada tugas agen atau AI yang sedang berjalan.";
        if (source === "callback") {
            await ctx.answerCbQuery(noTaskMsg).catch(() => {});
            await ctx.reply(noTaskMsg);
        } else {
            await ctx.reply(noTaskMsg, { reply_to_message_id: ctx.message?.message_id });
        }
    }

    return wasRunning;
}

bot.command(["batal", "cancel", "stop", "abort"], async (ctx) => {
    await handleCancelTask(ctx, "command");
});

bot.command(["reset", "new"], (ctx) => {
    chatSessions.delete(ctx.chat.id);
    agentSessions.delete(ctx.chat.id);
    ctx.reply("Sesi percakapan obrolan (VPS 1) dan sesi agen (VPS 2) berhasil di-reset. Pertanyaan berikutnya akan membuka sesi baru.", { parse_mode: "HTML" });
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
bot.action("btn_canvas_report", async (ctx) => {
    await ctx.answerCbQuery("Menyiapkan Canvas Report Dual-VPS...").catch(() => {});
    const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
    try {
        const { execSync } = require("child_process");
        execSync("/home/rdev/.local/bin/generate-system-report", { timeout: 15000 });
        stopTyping();
        await ctx.replyWithPhoto(
            { source: "/tmp/system_report.png" },
            {
                caption: "<b>Laporan Visual Kanvas Multi-VPS:</b>\n• VPS-1 (Gateway) & VPS-2 (Compute Node)\n• Status Kuota AI & Layanan PM2",
                parse_mode: "HTML",
                ...statusInlineKeyboard
            }
        );
    } catch (e) {
        stopTyping();
        ctx.reply("Gagal menghasilkan canvas report: " + escapeHtml(e.message));
    }
});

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

bot.action("btn_open_menu", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { text, keyboard } = getMainMenuContent();
    try {
        await ctx.editMessageText(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    } catch (_) {
        ctx.reply(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    }
});

bot.action("btn_open_model", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { text, keyboard } = renderModelMessage();
    try {
        await ctx.editMessageText(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    } catch (_) {
        ctx.reply(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    }
});

bot.action("btn_open_switch", async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { text, keyboard } = renderSwitchMessage();
    try {
        await ctx.editMessageText(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    } catch (_) {
        ctx.reply(text, {
            parse_mode: "HTML",
            ...keyboard
        });
    }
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
    await handleCancelTask(ctx, "callback");
});

bot.action(/^cancel_task:(.+)$/, async (ctx) => {
    const targetTaskId = ctx.match[1];
    await ctx.answerCbQuery("Membatalkan tugas...").catch(() => {});
    await handleCancelTask(ctx, "callback", targetTaskId);
});

bot.action("btn_pending_list", async (ctx) => {
    await ctx.answerCbQuery("Memuat daftar pending...").catch(() => {});
    await sendPendingList(ctx);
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
    const taskNotice = (activeAgentTasks.size > 0)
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

    // Multi-task parallel execution: tidak memblokir saat ada tugas berjalan
    const taskId = `task_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const runningAgentCount = Array.from(activeAgentTasks.values()).filter((t) => t.type === "agen").length;
    const taskIndex = runningAgentCount + 1;
    const taskLabel = runningAgentCount > 0 ? `[Agent Task #${taskIndex}]` : `[Agent Task]`;

    const startTime = Date.now();
    const steps = [];
    let statusMsg = null;
    let lastEditTime = 0;
    let pendingEditTimer = null;
    let isTaskFinished = false;

    const existingSession = agentSessions.get(chatId);
    const isResuming = Boolean(existingSession && existingSession.conversationId && runningAgentCount === 0);
    const conversationId = isResuming ? (existingSession?.conversationId || null) : null;

    // 1. Jalankan indikator mengetik kontinu di header obrolan Telegram
    const stopTyping = startContinuousTyping(ctx.telegram, chatId);

    // Objek pelacak tugas
    const currentTaskHandle = {
        id: taskId,
        type: "agen",
        chatId,
        targetMsgId,
        statusMsg: null,
        isRunning: true,
        isCancelled: false,
        prompt: taskPrompt,
        startTime,
        stopTyping,
        cancel: () => {}
    };
    activeAgentTasks.set(taskId, currentTaskHandle);

    // 2. Kirim Bubble Status Awal (Format ramping & presisi)
    try {
        statusMsg = await ctx.reply(
            `<b>${taskLabel}</b> <code>[00] Inisialisasi...</code> (0s)`,
            {
                parse_mode: "HTML",
                reply_to_message_id: targetMsgId,
                ...makeCancelKeyboard(taskId)
            }
        );
        currentTaskHandle.statusMsg = statusMsg;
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
            `<b>${taskLabel}</b> <code>${escapeHtml(currentStep)}</code> (${elapsedSec}s)`;

        try {
            await ctx.telegram.editMessageText(
                chatId,
                statusMsg.message_id,
                undefined,
                bubbleHtml,
                {
                    parse_mode: "HTML",
                    ...makeCancelKeyboard(taskId)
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

    try {
        const taskRunner = runAgyTask(taskPrompt, {
            effort: "medium",
            remote: true,
            timeoutMs: 120 * 60 * 1000,
            conversationId,
            isResuming,
            onStep,
            onChild: (child) => {
                currentTaskHandle.child = child;
            }
        });

        currentTaskHandle.taskRunner = taskRunner;
        currentTaskHandle.cancel = () => {
            currentTaskHandle.isRunning = false;
            currentTaskHandle.isCancelled = true;
            isTaskFinished = true;
            if (pendingEditTimer) clearTimeout(pendingEditTimer);
            stopTyping();
            taskRunner.cancel();
        };

        if (currentTaskHandle.isCancelled) {
            taskRunner.cancel();
        }

        const resultObj = await taskRunner;
        const result = (resultObj.text || String(resultObj)).trim();
        if (resultObj.conversationId) {
            agentSessions.set(chatId, {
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
            agentSessions.delete(chatId);
        }

        const isCancelled = err.isCancelled || err.message === "TASK_CANCELLED_BY_USER" || currentTaskHandle.isCancelled;
        if (isCancelled) {
            if (statusMsg) {
                try {
                    await ctx.telegram.editMessageText(
                        chatId,
                        statusMsg.message_id,
                        undefined,
                        "🛑 <b>Tugas agen dibatalkan oleh Tuan Rahmat.</b>",
                        { parse_mode: "HTML" }
                    );
                } catch (_) {}
            }
            return;
        }

        if (statusMsg) {
            try {
                await ctx.telegram.deleteMessage(chatId, statusMsg.message_id);
            } catch (_) {}
        }
        await ctx.reply(`Error tugas: ${err.message}`, { reply_to_message_id: targetMsgId });
    } finally {
        activeAgentTasks.delete(taskId);
    }
}

// ==========================================
// 9. HANDLER PESAN TEKS & SMART ROUTER
// ==========================================
bot.on("text", async (ctx) => {
    const text = (ctx.message.text || "").trim();
    if (!text) return;

    // 0. Intercept Pembatalan Tugas (.batal, /batal, batal, .cancel, stop, batalkan, dll.)
    if (/^[\/\.]?(batal|batalkan|cancel|stop|abort)[!.]*$/i.test(text)) {
        return handleCancelTask(ctx, "text");
    }

    // Intercept Monitoring Tugas & Projek Aktif (.tasks, /tasks, .projects, /projects, .projek, /projek, .tugas, /tugas)
    if (/^[\/\.]?(tasks|projects|projek|tugas|aktif)$/i.test(text)) {
        return ctx.reply(renderActiveTasksMessage(), { parse_mode: "HTML" });
    }

    // Intercept Fitur .tourl / /tourl sebelum media reply handler
    if (/^[\/\.]?(tourl|url)\b/i.test(text)) {
        return handleTourlMessage(ctx);
    }

    // Intercept jika pesan teks ini me-reply Foto atau Dokumen
    const isMediaReply = await handleReplyToMedia(ctx, runAgentFlow);
    if (isMediaReply) return;

    // Intercept Reply ke daftar /pending (balas dengan angka: 1, 2, dst.)
    const replyToId = ctx.message?.reply_to_message?.message_id;
    if (replyToId && /^\d+$/.test(text)) {
        const session = getPendingSession(ctx.chat.id, replyToId);
        if (session) {
            const idx = parseInt(text, 10) - 1;
            const target = session.items[idx];
            if (!target) {
                return ctx.reply(`Nomor <code>${escapeHtml(text)}</code> tidak ada di daftar pending (1–${session.items.length}).`, { parse_mode: "HTML" });
            }
            const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
            const res = pushPendingProject(target);
            stopTyping();
            if (res.ok) {
                return ctx.reply(
                    `Berhasil push <b>${escapeHtml(target.name)}</b> [<code>${escapeHtml(target.branch)}</code> @ <code>${escapeHtml(res.hash)}</code>]\n<pre>${escapeHtml(res.details)}</pre>`,
                    { parse_mode: "HTML" }
                );
            }
            return ctx.reply(
                `Gagal push <b>${escapeHtml(target.name)}</b>:\n<pre>${escapeHtml(res.error)}</pre>`,
                { parse_mode: "HTML" }
            );
        }
    }

    if (/^[\/\.]pending(?:\s+.*)?$/i.test(text)) {
        const rawArg = text.replace(/^[\/\.]pending\s*/i, "").trim();
        return handlePendingCommand(ctx, rawArg);
    }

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

    // Intercept Perintah Menu Utama (Bubble Chat Interaktif)
    if (
        text === "menu" ||
        text === ".menu" ||
        text === "/menu" ||
        text.toLowerCase() === "menu" ||
        text.toLowerCase() === "buka menu"
    ) {
        const { text: msgText, keyboard } = getMainMenuContent();
        return ctx.reply(msgText, { parse_mode: "HTML", ...keyboard });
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
                const taskNotice = (activeAgentTasks.size > 0)
                    ? "\n\n<i>Catatan: Tugas agen yang sedang berjalan tetap menggunakan token saat ia dimulai. Akun baru ini akan aktif untuk tugas berikutnya atau setelah /batal.</i>"
                    : "";
                return ctx.reply(`Akun AGY aktif beralih ke: <b>${escapeHtml(accName)}</b>${taskNotice}`, { parse_mode: "HTML" });
            }
            return ctx.reply(`Gagal beralih akun: ${escapeHtml(res.error || "Profil tidak ditemukan")}`);
        }
        const { text: msgText, keyboard } = renderSwitchMessage();
        const taskNotice = (activeAgentTasks.size > 0)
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
    if (text === ".canvas" || text === ".report" || text === ".vps2") {
        const stopTyping = startContinuousTyping(ctx.telegram, ctx.chat.id);
        try {
            const { execSync } = require("child_process");
            execSync("/home/rdev/.local/bin/generate-system-report", { timeout: 15000 });
            stopTyping();
            return ctx.replyWithPhoto(
                { source: "/tmp/system_report.png" },
                {
                    caption: "<b>Laporan Visual Kanvas Multi-VPS:</b>\n• VPS-1 (Gateway) & VPS-2 (Compute Node)\n• Status Kuota AI & Layanan PM2",
                    parse_mode: "HTML",
                    ...statusInlineKeyboard
                }
            );
        } catch (e) {
            stopTyping();
            return ctx.reply("Gagal menghasilkan canvas report: " + escapeHtml(e.message));
        }
    }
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

    // Jika pesan me-reply percakapan sebelumnya dan bukan command fast (.ai) eksplisit,
    // eskalasikan ke mode agen agar task progress bubble tetap tampil secara interaktif.
    const isReplyConversation = Boolean(replyChainContext && explicitCommand !== "ai");

    // D. Rute Mode Agen (Otonom, DevOps, Coding, Step Progress [01], Typing Kontinu)
    if (route.mode === "agen" || isReplyConversation) {
        if (!cleanPrompt) {
            return ctx.reply("Sertakan tugas yang ingin dikerjakan oleh agen, contoh:\n<code>.agen periksa status repositori git</code>", { parse_mode: "HTML", reply_to_message_id: ctx.message.message_id });
        }
        // Eksekusi task di background agar polling loop Telegraf TIDAK terblokir
        runAgentFlow(ctx, finalPromptWithContext).catch((err) => {
            console.error("[AGENT FLOW ERR]", err);
        });
        return;
    }

    // E. Rute Mode Cepat (Fast AI Chat di VPS 1 - tidak memblokir / terblokir task VPS 2)
    if (!cleanPrompt) {
        return ctx.reply("Sertakan pertanyaan atau pesan untuk AI.", { reply_to_message_id: ctx.message.message_id });
    }

    const fastTaskId = `fast_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const runningFastCount = Array.from(activeAgentTasks.values()).filter((t) => t.type === "fast_ai").length;
    const chatId = ctx.chat.id;
    const existingSession = chatSessions.get(chatId);
    const isResuming = Boolean(existingSession && existingSession.conversationId && runningFastCount === 0);
    const conversationId = isResuming ? (existingSession?.conversationId || null) : null;

    const stopTyping = startContinuousTyping(ctx.telegram, chatId);

    const fastTaskHandle = {
        id: fastTaskId,
        type: "fast_ai",
        chatId,
        prompt: cleanPrompt,
        startTime: Date.now(),
        isRunning: true,
        isCancelled: false,
        stopTyping,
        cancel: () => {}
    };
    activeAgentTasks.set(fastTaskId, fastTaskHandle);

    const taskRunner = runAgyTask(finalPromptWithContext, {
        effort: "low",
        remote: false,
        timeoutMs: 60 * 60 * 1000,
        conversationId,
        isResuming
    });

    fastTaskHandle.taskRunner = taskRunner;
    fastTaskHandle.cancel = () => {
        fastTaskHandle.isRunning = false;
        fastTaskHandle.isCancelled = true;
        stopTyping();
        taskRunner.cancel();
    };

    if (fastTaskHandle.isCancelled) {
        taskRunner.cancel();
    }

    // Jalankan chat AI di background tanpa menahan polling update Telegraf
    (async () => {
        try {
            const resultObj = await taskRunner;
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
            if (err.isCancelled || err.message === "TASK_CANCELLED_BY_USER" || fastTaskHandle.isCancelled) {
                return;
            }
            await ctx.reply(`Error: ${err.message}`, { reply_to_message_id: ctx.message.message_id });
        } finally {
            activeAgentTasks.delete(fastTaskId);
        }
    })().catch((err) => {
        console.error("[FAST AI CHAT ERR]", err);
    });
});

// Handler Foto Masuk (dengan atau tanpa caption)
bot.on("photo", async (ctx) => {
    const caption = (ctx.message.caption || "").trim();
    if (/^[!.\/]?(tourl|url)\b/i.test(caption)) {
        const photos = ctx.message.photo;
        if (photos && photos.length > 0) {
            const photo = photos[photos.length - 1];
            return processTourl(ctx, photo.file_id, "jpg").catch((err) => {
                console.error("[TOURL PHOTO ERR]", err);
            });
        }
    }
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
    const caption = (ctx.message.caption || "").trim();
    if (/^[!.\/]?(tourl|url)\b/i.test(caption)) {
        const doc = ctx.message.document;
        if (doc) {
            const mime = (doc.mime_type || "").toLowerCase();
            const fileName = (doc.file_name || "").toLowerCase();
            const isImage = mime.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(fileName);
            if (isImage) {
                const ext = path.extname(fileName).replace(".", "") || "jpg";
                return processTourl(ctx, doc.file_id, ext).catch((err) => {
                    console.error("[TOURL DOC ERR]", err);
                });
            }
            return ctx.reply("⚠️ Fitur .tourl saat ini khusus untuk berkas gambar (JPG, PNG, WEBP, GIF).", { reply_to_message_id: ctx.message.message_id });
        }
    }
    handleDocumentMessage(ctx, runAgentFlow).catch((err) => {
        console.error("[DOCUMENT HANDLER ERR]", err);
    });
});

// ==========================================
// 10. PELUNCURAN BOT & REGISTRASI MENU NATIVE
// ==========================================
bot.launch().then(async () => {
    console.log(`[TELEGRAM] Bot ${config.botName} (@agency_rdev_bot) aktif dan online.`);

    // Inisialisasi pembersihan berkas CDN kedaluwarsa secara berkala
    try {
        startCdnCleanupJob();
    } catch (cdnErr) {
        console.error("[CDN INIT ERR]", cdnErr.message);
    }

    // Registrasi menu native Telegram command (tombol [/] di pojok kiri bawah)
    try {
        await bot.telegram.setMyCommands([
            { command: "menu", description: "Buka menu navigasi" },
            { command: "status", description: "Status resource VPS (CPU, RAM, Disk)" },
            { command: "pm2", description: "Status & proses layanan PM2" },
            { command: "agen", description: "Jalankan tugas coding & DevOps otonom" },
            { command: "ai", description: "Tanya jawab cepat AI" },
            { command: "tasks", description: "Pantau tugas & proyek yang sedang berjalan" },
            { command: "pending", description: "Input & cek daftar project sebelum push" },
            { command: "tourl", description: "Buat URL gambar CDN (auto-hapus 1h)" },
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
