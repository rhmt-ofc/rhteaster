const fs = require("fs");
const path = require("path");
const https = require("https");
const { execFileSync } = require("child_process");
const config = require("../config");
const { escapeHtml } = require("./systemMonitor");

const DOWNLOADS_DIR = path.join(__dirname, "../downloads");
const VPS2_HOST = config.vps2Host || "vps2";
const VPS2_DOWNLOADS_DIR = config.vps2DownloadsDir || "/root/tg-agent-bot/downloads";

/**
 * Sinkronkan media unduhan ke VPS 2 Worker agar agen remote dapat membaca file via read_file.
 * Mengembalikan path file yang dapat dibaca langsung oleh agen di VPS 2.
 */
function syncMediaToVps2(localPath) {
    try {
        const resolved = path.resolve(localPath);
        const targetDir = path.resolve(VPS2_DOWNLOADS_DIR);
        if (resolved.startsWith(targetDir + path.sep)) {
            return resolved;
        }
        const fileName = path.basename(resolved);
        const remotePath = `${VPS2_DOWNLOADS_DIR}/${fileName}`;
        execFileSync("scp", [
            "-p", "-q",
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=8",
            resolved,
            `${VPS2_HOST}:${remotePath}`
        ], { timeout: 25000, stdio: "ignore" });
        return remotePath;
    } catch (_) {
        return localPath;
    }
}

/**
 * Pastikan direktori unduhan tersedia
 */
function ensureDownloadsDir() {
    if (!fs.existsSync(DOWNLOADS_DIR)) {
        fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
    }
    return DOWNLOADS_DIR;
}

/**
 * Unduh berkas dari Telegram Bot API ke VPS lokal via IPv4 (dengan timeout hingga 90 detik & retry)
 */
async function downloadTelegramFile(telegram, fileId, destFileName, timeoutMs = 90000) {
    let lastError = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
        let fileStream = null;
        let destPath = null;
        try {
            const dir = ensureDownloadsDir();
            const safeName = (destFileName || `file_${Date.now()}`).replace(/[^\w\.\-\_]/g, "_");
            destPath = path.join(dir, safeName);

            const downloadPromise = new Promise(async (resolve, reject) => {
                try {
                    const link = await telegram.getFileLink(fileId);
                    const urlStr = link.href || link.toString();

                    fileStream = fs.createWriteStream(destPath);
                    const req = https.get(urlStr, { family: 4 }, (res) => {
                        if (res.statusCode !== 200) {
                            if (fileStream) fileStream.close();
                            try { fs.unlinkSync(destPath); } catch (_) {}
                            return reject(new Error(`Server Telegram status HTTP ${res.statusCode}`));
                        }
                        res.pipe(fileStream);
                        fileStream.on("finish", () => {
                            fileStream.close();
                            resolve(destPath);
                        });
                    });

                    req.on("error", (err) => {
                        if (fileStream) fileStream.close();
                        try { fs.unlinkSync(destPath); } catch (_) {}
                        reject(err);
                    });
                } catch (err) {
                    if (fileStream) fileStream.close();
                    try { fs.unlinkSync(destPath); } catch (_) {}
                    reject(err);
                }
            });

            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    if (fileStream) fileStream.close();
                    try { fs.unlinkSync(destPath); } catch (_) {}
                    reject(new Error(`Timeout (${Math.round(timeoutMs / 1000)} detik) saat mengunduh berkas dari Telegram.`));
                }, timeoutMs);
            });

            return await Promise.race([downloadPromise, timeoutPromise]);
        } catch (err) {
            lastError = err;
            if (attempt < 2) {
                await new Promise((r) => setTimeout(r, 2000));
            }
        }
    }

    throw lastError || new Error("Gagal mengunduh berkas dari Telegram setelah percobaan ulang.");
}

/**
 * Handler ketika Tuan Rahmat mengirim Foto (dengan/tanpa caption)
 */
async function handlePhotoMessage(ctx, runAgentFlow) {
    const photos = ctx.message.photo;
    if (!photos || photos.length === 0) return;

    // Ambil resolusi tertinggi (elemen terakhir)
    const photo = photos[photos.length - 1];
    const rawCaption = (ctx.message.caption || "").trim();
    const cleanCaption = rawCaption.replace(/^\.?(agen|ai|task)\s*/i, "").trim();
    const caption = cleanCaption || "Analisis dan jelaskan isi gambar ini secara detail.";

    try {
        const fileName = `img_${Date.now()}_${photo.file_unique_id || "photo"}.jpg`;
        const localPath = await downloadTelegramFile(ctx.telegram, photo.file_id, fileName);
        const agentPath = syncMediaToVps2(localPath);

        const taskPrompt = (
            `[Lampiran Gambar di VPS: ${agentPath}]\n` +
            `Instruksi Tuan Rahmat: "${caption}"\n\n` +
            `(Catatan: Berkas gambar ini tersimpan di VPS. Gunakan alat read_file pada path tersebut untuk melihat gambar dan berikan analisis lengkap).`
        );

        runAgentFlow(ctx, taskPrompt).catch((err) => {
            console.error("[MEDIA AGENT ERR]", err);
        });
        return;
    } catch (err) {
        console.error("[PHOTO DOWNLOAD ERR]", err);
        return ctx.reply(`⚠️ Gagal memproses gambar: ${err.message}`, { reply_to_message_id: ctx.message.message_id });
    }
}

/**
 * Handler ketika Tuan Rahmat mengirim Animasi (GIF) atau Video (dengan/tanpa caption)
 */
async function handleAnimationOrVideoMessage(ctx, runAgentFlow) {
    const media = ctx.message.animation || ctx.message.video;
    if (!media) return;

    const rawCaption = (ctx.message.caption || "").trim();
    const cleanCaption = rawCaption.replace(/^\.?(agen|ai|task)\s*/i, "").trim();
    const caption = cleanCaption || "Periksa dan analisis media video/animasi ini.";

    try {
        const isAnim = Boolean(ctx.message.animation);
        const ext = isAnim ? "gif" : "mp4";
        const fileName = `media_${Date.now()}_${media.file_unique_id || "clip"}.${ext}`;
        const localPath = await downloadTelegramFile(ctx.telegram, media.file_id, fileName);
        const agentPath = syncMediaToVps2(localPath);

        const taskPrompt = (
            `[Lampiran ${isAnim ? "Animasi/GIF" : "Video"} di VPS: ${agentPath}]\n` +
            `Instruksi Tuan Rahmat: "${caption}"\n\n` +
            `(Catatan: Berkas media tersimpan di VPS pada ${agentPath}. Gunakan alat read_file langsung atau manfaatkan ffmpeg/ffprobe untuk memeriksa metadata dan mengekstrak frame gambar guna menganalisis visual serta audio secara detail).`
        );

        runAgentFlow(ctx, taskPrompt).catch((err) => {
            console.error("[MEDIA AGENT ERR]", err);
        });
        return;
    } catch (err) {
        console.error("[MEDIA DOWNLOAD ERR]", err);
        return ctx.reply(`⚠️ Gagal memproses ${ctx.message.animation ? "animasi" : "video"}: ${err.message}`, { reply_to_message_id: ctx.message.message_id });
    }
}

/**
 * Handler ketika Tuan Rahmat mengirim Dokumen / File (dengan/tanpa caption)
 */
async function handleDocumentMessage(ctx, runAgentFlow) {
    const doc = ctx.message.document;
    if (!doc) return;

    const rawName = doc.file_name || `doc_${Date.now()}`;
    const rawCaption = (ctx.message.caption || "").trim();
    const cleanCaption = rawCaption.replace(/^\.?(agen|ai|task)\s*/i, "").trim();
    const caption = cleanCaption || `Periksa dan analisis isi berkas ${rawName}.`;

    try {
        const localPath = await downloadTelegramFile(ctx.telegram, doc.file_id, rawName);
        const agentPath = syncMediaToVps2(localPath);

        const taskPrompt = (
            `[Lampiran Berkas di VPS: ${agentPath} (${rawName})]\n` +
            `Instruksi Tuan Rahmat: "${caption}"\n\n` +
            `(Catatan: Berkas ini telah diunduh dari Telegram ke sistem VPS. Periksa isinya jika diperlukan dan selesaikan instruksi).`
        );

        runAgentFlow(ctx, taskPrompt).catch((err) => {
            console.error("[MEDIA AGENT ERR]", err);
        });
        return;
    } catch (err) {
        console.error("[DOCUMENT DOWNLOAD ERR]", err);
        return ctx.reply(`Gagal memproses berkas: ${err.message}`, { reply_to_message_id: ctx.message.message_id });
    }
}

/**
 * Handler ketika Tuan Rahmat mengirim teks yang ME-REPLY foto atau dokumen
 */
async function handleReplyToMedia(ctx, runAgentFlow) {
    const replyMsg = ctx.message.reply_to_message;
    if (!replyMsg) return false;

    const userText = (ctx.message.text || "").trim();
    if (!userText) return false;

    // Bersihkan prefix .agen / .ai dari teks pengguna dan caption asal
    const cleanUserText = userText.replace(/^\.?(agen|ai|task)\s*/i, "").trim();
    const originalCaption = (replyMsg.caption || "").replace(/^\.?(agen|ai|task)\s*/i, "").trim();

    let taskInstruction = "";
    if (cleanUserText && originalCaption) {
        taskInstruction = `${originalCaption}\n\nInstruksi tambahan: ${cleanUserText}`;
    } else if (cleanUserText) {
        taskInstruction = cleanUserText;
    } else if (originalCaption) {
        taskInstruction = originalCaption;
    } else {
        taskInstruction = "Analisis dan jelaskan isi berkas ini secara detail.";
    }

    // A. Reply ke Foto
    if (replyMsg.photo && replyMsg.photo.length > 0) {
        const photo = replyMsg.photo[replyMsg.photo.length - 1];
        try {
            const fileName = `reply_img_${Date.now()}_${photo.file_unique_id || "photo"}.jpg`;
            const localPath = await downloadTelegramFile(ctx.telegram, photo.file_id, fileName);
            const agentPath = syncMediaToVps2(localPath);

            const taskPrompt = (
                `[Lampiran Gambar dari pesan yang di-reply: ${agentPath}]\n` +
                `Instruksi Tuan Rahmat: "${taskInstruction}"\n\n` +
                `(Catatan: Periksa gambar tersebut menggunakan read_file pada path di atas dan berikan jawaban yang tepat).`
            );

            runAgentFlow(ctx, taskPrompt).catch((err) => {
                console.error("[REPLY MEDIA ERR]", err);
            });
            return true;
        } catch (err) {
            console.error("[REPLY PHOTO ERR]", err);
            ctx.reply(`Gagal memproses gambar yang di-reply: ${err.message}`);
            return true;
        }
    }

    // B. Reply ke Dokumen / Berkas
    if (replyMsg.document) {
        const doc = replyMsg.document;
        const rawName = doc.file_name || `reply_doc_${Date.now()}`;
        try {
            const localPath = await downloadTelegramFile(ctx.telegram, doc.file_id, rawName);
            const agentPath = syncMediaToVps2(localPath);

            const taskPrompt = (
                `[Lampiran Berkas dari pesan yang di-reply: ${agentPath} (${rawName})]\n` +
                `Instruksi Tuan Rahmat: "${taskInstruction}"\n\n` +
                `(Catatan: Berkas ini telah diunduh dari Telegram ke VPS. Periksa isinya dan jawab instruksi Tuan Rahmat).`
            );

            runAgentFlow(ctx, taskPrompt).catch((err) => {
                console.error("[REPLY MEDIA ERR]", err);
            });
            return true;
        } catch (err) {
            console.error("[REPLY DOC ERR]", err);
            ctx.reply(`⚠️ Gagal memproses berkas yang di-reply: ${err.message}`);
            return true;
        }
    }

    // C. Reply ke Animasi (GIF) atau Video
    if (replyMsg.animation || replyMsg.video) {
        const media = replyMsg.animation || replyMsg.video;
        const isAnim = Boolean(replyMsg.animation);
        const ext = isAnim ? "gif" : "mp4";
        try {
            const fileName = `reply_media_${Date.now()}_${media.file_unique_id || "clip"}.${ext}`;
            const localPath = await downloadTelegramFile(ctx.telegram, media.file_id, fileName);
            const agentPath = syncMediaToVps2(localPath);

            const taskPrompt = (
                `[Lampiran ${isAnim ? "Animasi/GIF" : "Video"} dari pesan yang di-reply: ${agentPath}]\n` +
                `Instruksi Tuan Rahmat: "${taskInstruction}"\n\n` +
                `(Catatan: Berkas media tersimpan di VPS pada ${agentPath}. Gunakan alat read_file langsung atau manfaatkan ffmpeg/ffprobe untuk memeriksa metadata dan mengekstrak frame gambar guna menganalisis visual serta audio secara detail).`
            );

            runAgentFlow(ctx, taskPrompt).catch((err) => {
                console.error("[REPLY MEDIA ERR]", err);
            });
            return true;
        } catch (err) {
            console.error("[REPLY MEDIA ERR]", err);
            ctx.reply(`⚠️ Gagal memproses media yang di-reply: ${err.message}`);
            return true;
        }
    }

    return false;
}

/**
 * Kirim berkas dari VPS ke Telegram Tuan Rahmat
 */
async function sendFileToUser(ctx, targetPath) {
    if (!targetPath) {
        return ctx.reply("Gunakan format: <code>/get &lt;path_file&gt;</code>\nContoh: <code>/get config.js</code>", { parse_mode: "HTML" });
    }

    let cleanPath = targetPath.trim().replace(/^["']|["']$/g, "");
    const resolvedPath = path.isAbsolute(cleanPath)
        ? path.normalize(cleanPath)
        : path.normalize(path.join("/home/rdev", cleanPath));

    if (!fs.existsSync(resolvedPath)) {
        return ctx.reply(`Berkas tidak ditemukan: <code>${escapeHtml(resolvedPath)}</code>`, { parse_mode: "HTML" });
    }

    let stat;
    try {
        stat = fs.statSync(resolvedPath);
    } catch (e) {
        return ctx.reply(`Gagal membaca informasi berkas: ${escapeHtml(e.message)}`);
    }

    if (stat.isDirectory()) {
        return ctx.reply(`Jalur ini adalah folder/direktori: <code>${escapeHtml(resolvedPath)}</code>\nGunakan perintah <code>$ ls -la ${cleanPath}</code> atau arsipkan menjadi .zip terlebih dahulu.`, { parse_mode: "HTML" });
    }

    const maxSize = 50 * 1024 * 1024; // 50MB batas Telegram Bot API
    if (stat.size > maxSize) {
        const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
        return ctx.reply(`Ukuran berkas terlalu besar (${sizeMb} MB). Batas maksimum Telegram Bot API adalah 50 MB.`, { parse_mode: "HTML" });
    }

    const fileName = path.basename(resolvedPath);
    const ext = path.extname(fileName).toLowerCase();
    const isImage = [".jpg", ".jpeg", ".png", ".webp"].includes(ext);

    try {
        if (isImage) {
            await ctx.replyWithPhoto({ source: resolvedPath }, {
                caption: `<b>${escapeHtml(fileName)}</b>\n<code>${escapeHtml(resolvedPath)}</code>`,
                parse_mode: "HTML",
                reply_to_message_id: ctx.message?.message_id
            });
        } else {
            await ctx.replyWithDocument({ source: resolvedPath, filename: fileName }, {
                caption: `<b>${escapeHtml(fileName)}</b>\n<code>${escapeHtml(resolvedPath)}</code>`,
                parse_mode: "HTML",
                reply_to_message_id: ctx.message?.message_id
            });
        }
    } catch (err) {
        ctx.reply(`Gagal mengirim berkas: ${err.message}`, { reply_to_message_id: ctx.message?.message_id });
    }
}

module.exports = {
    downloadTelegramFile,
    handlePhotoMessage,
    handleAnimationOrVideoMessage,
    handleDocumentMessage,
    handleReplyToMedia,
    sendFileToUser,
    DOWNLOADS_DIR
};
