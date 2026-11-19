const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const config = require("../config");

const CDN_DIR = config.cdnDir || "/root/rhmt-dashboard/public/cdn";
const CDN_BASE_URL = config.cdnBaseUrl || "http://168.144.101.145/cdn";
const CDN_TTL_MS = config.cdnTtlMs || 60 * 60 * 1000; // 1 Jam
const VPS2_HOST = config.vps2Host || "vps2";

/**
 * Cek apakah direktori CDN berada secara lokal & bisa ditulis (VPS 2)
 * atau harus dikirim via SCP ke VPS 2 (saat bot berjalan di VPS 1).
 */
function isLocalCdnWritable() {
    try {
        if (!fs.existsSync(CDN_DIR)) return false;
        fs.accessSync(CDN_DIR, fs.constants.W_OK);
        return true;
    } catch (_) {
        return false;
    }
}

/**
 * Pastikan direktori CDN lokal tersedia (khusus mode lokal VPS 2)
 */
function ensureLocalCdnDir() {
    if (!fs.existsSync(CDN_DIR)) {
        fs.mkdirSync(CDN_DIR, { recursive: true });
    }
    return CDN_DIR;
}

/**
 * Format ukuran byte ke string terbaca
 */
function formatBytes(bytes) {
    if (!bytes || bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

/**
 * Pembersihan berkas kedaluwarsa (> 1 jam) jika berjalan lokal di VPS 2
 */
function cleanExpiredFiles() {
    if (!isLocalCdnWritable()) return;
    try {
        const dir = ensureLocalCdnDir();
        const files = fs.readdirSync(dir);
        const now = Date.now();
        let deletedCount = 0;

        for (const file of files) {
            if (file.startsWith(".")) continue;
            const fullPath = path.join(dir, file);
            try {
                const stat = fs.statSync(fullPath);
                if (stat.isFile() && (now - stat.mtimeMs >= CDN_TTL_MS)) {
                    fs.unlinkSync(fullPath);
                    deletedCount++;
                }
            } catch (_) {}
        }
        if (deletedCount > 0) {
            console.log(`[CDN CLEANUP] Menghapus ${deletedCount} berkas kedaluwarsa.`);
        }
    } catch (err) {
        console.error("[CDN CLEANUP ERR]", err.message);
    }
}

/**
 * Jadwalkan penghapusan spesifik berkas setelah TTL (mode lokal)
 */
function scheduleFileDeletion(filePath, ttlMs = CDN_TTL_MS) {
    const timer = setTimeout(() => {
        try {
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                console.log(`[CDN EXPIRED] Berkas otomatis dihapus: ${path.basename(filePath)}`);
            }
        } catch (err) {
            console.error(`[CDN EXPIRED ERR] Gagal menghapus ${filePath}:`, err.message);
        }
    }, ttlMs);

    if (timer.unref) {
        timer.unref();
    }
}

/**
 * Unduh berkas dari Telegram Bot API ke path target via IPv4
 */
function downloadTelegramToPath(telegram, fileId, destPath, timeoutMs = 60000) {
    return new Promise(async (resolve, reject) => {
        let fileStream = null;
        let isAborted = false;

        const timer = setTimeout(() => {
            isAborted = true;
            if (fileStream) fileStream.close();
            if (fs.existsSync(destPath)) {
                try { fs.unlinkSync(destPath); } catch (_) {}
            }
            reject(new Error("Timeout mengunduh berkas dari Telegram."));
        }, timeoutMs);

        try {
            fileStream = fs.createWriteStream(destPath);
            const link = await telegram.getFileLink(fileId);
            const urlStr = link.href || link.toString();

            const req = https.get(urlStr, { family: 4 }, (res) => {
                if (res.statusCode !== 200) {
                    clearTimeout(timer);
                    if (fileStream) fileStream.close();
                    try { fs.unlinkSync(destPath); } catch (_) {}
                    return reject(new Error(`Server Telegram mengembalikan status HTTP ${res.statusCode}`));
                }

                res.pipe(fileStream);

                fileStream.on("finish", () => {
                    clearTimeout(timer);
                    fileStream.close();
                    if (!isAborted) {
                        resolve(destPath);
                    }
                });
            });

            req.on("error", (err) => {
                clearTimeout(timer);
                if (fileStream) fileStream.close();
                try { fs.unlinkSync(destPath); } catch (_) {}
                reject(err);
            });
        } catch (err) {
            clearTimeout(timer);
            if (fileStream) fileStream.close();
            if (fs.existsSync(destPath)) {
                try { fs.unlinkSync(destPath); } catch (_) {}
            }
            reject(err);
        }
    });
}

/**
 * Kirim berkas lokal ke direktori CDN di VPS 2 via SCP
 */
function uploadToVps2Cdn(localPath, fileName) {
    const remotePath = `${VPS2_HOST}:${CDN_DIR}/${fileName}`;
    try {
        execFileSync("scp", [
            "-p", "-q",
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=10",
            localPath,
            remotePath
        ], { timeout: 30000, stdio: "pipe" });
    } catch (err) {
        // Pastikan folder CDN di VPS 2 ada lalu coba sekali lagi
        execFileSync("ssh", [
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=10",
            VPS2_HOST,
            `mkdir -p "${CDN_DIR}"`
        ], { timeout: 15000, stdio: "pipe" });
        execFileSync("scp", [
            "-p", "-q",
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=10",
            localPath,
            remotePath
        ], { timeout: 30000, stdio: "pipe" });
    }
}

/**
 * Eksekusi utama .tourl: Buat URL publik & jadwalkan auto-delete 1 jam
 */
async function processTourl(ctx, fileId, ext = "jpg") {
    const targetMsgId = ctx.message?.message_id;
    let progressMsg = null;

    try {
        progressMsg = await ctx.reply("Mengunggah gambar ke CDN...", {
            reply_to_message_id: targetMsgId
        });
    } catch (_) {}

    let tempLocalPath = null;
    try {
        const cleanExt = (ext || "jpg").replace(/^\./, "").toLowerCase();
        const randHash = crypto.randomBytes(4).toString("hex");
        const fileName = `img_${Date.now()}_${randHash}.${cleanExt}`;

        let fileSize = 0;
        if (isLocalCdnWritable()) {
            const destPath = path.join(ensureLocalCdnDir(), fileName);
            await downloadTelegramToPath(ctx.telegram, fileId, destPath);
            fileSize = fs.statSync(destPath).size;
            scheduleFileDeletion(destPath, CDN_TTL_MS);
        } else {
            tempLocalPath = path.join(os.tmpdir(), `tg_cdn_${fileName}`);
            await downloadTelegramToPath(ctx.telegram, fileId, tempLocalPath);
            fileSize = fs.statSync(tempLocalPath).size;
            uploadToVps2Cdn(tempLocalPath, fileName);
            try { fs.unlinkSync(tempLocalPath); } catch (_) {}
            tempLocalPath = null;
        }

        const fileSizeStr = formatBytes(fileSize);

        // Hitung waktu kedaluwarsa (WIB / UTC+7)
        const expireDate = new Date(Date.now() + CDN_TTL_MS);
        const expireTimeStr = expireDate.toLocaleTimeString("id-ID", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            timeZone: "Asia/Jakarta"
        });

        const finalUrl = `${CDN_BASE_URL.replace(/\/+$/, "")}/${fileName}`;

        const successText = (
            `<b>TAUTAN CDN BERHASIL DIBUAT</b>\n\n` +
            `<b>URL Langsung:</b>\n` +
            `<code>${finalUrl}</code>\n\n` +
            `<b>Rincian Berkas:</b>\n` +
            `• Format : <code>${cleanExt.toUpperCase()}</code>\n` +
            `• Ukuran : <code>${fileSizeStr}</code>\n` +
            `• Masa Aktif : <b>1 Jam</b> (Kedaluwarsa ${expireTimeStr} WIB)\n\n` +
            `<i>Berkas tersimpan di CDN VPS 2 dan otomatis terhapus setelah 1 jam.</i>`
        );

        if (progressMsg) {
            try {
                await ctx.telegram.editMessageText(
                    ctx.chat.id,
                    progressMsg.message_id,
                    undefined,
                    successText,
                    { parse_mode: "HTML", disable_web_page_preview: false }
                );
                return;
            } catch (_) {}
        }

        await ctx.reply(successText, {
            parse_mode: "HTML",
            reply_to_message_id: targetMsgId,
            disable_web_page_preview: false
        });
    } catch (err) {
        if (tempLocalPath && fs.existsSync(tempLocalPath)) {
            try { fs.unlinkSync(tempLocalPath); } catch (_) {}
        }
        console.error("[TOURL ERR]", err);
        const errMsg = `Gagal membuat URL CDN: ${err.message || "Unknown error"}`;
        if (progressMsg) {
            try {
                await ctx.telegram.editMessageText(ctx.chat.id, progressMsg.message_id, undefined, errMsg);
                return;
            } catch (_) {}
        }
        await ctx.reply(errMsg, { reply_to_message_id: targetMsgId });
    }
}

/**
 * Mulai background job untuk membersihkan file kedaluwarsa secara berkala
 */
function startCdnCleanupJob() {
    cleanExpiredFiles();
    const interval = setInterval(cleanExpiredFiles, 10 * 60 * 1000);
    if (interval.unref) {
        interval.unref();
    }
}

module.exports = {
    processTourl,
    startCdnCleanupJob,
    cleanExpiredFiles,
    formatBytes
};
