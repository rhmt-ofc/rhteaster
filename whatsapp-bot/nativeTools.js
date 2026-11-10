/**
 * Native Deterministic Tools for wa-agent-bot
 * 100% 0 Token, Ultra-Fast Response (< 1-3 detik)
 * (Kategori 1: Media/Audio, Kategori 2: DevOps/VPS, Kategori 4: Utilitas Harian)
 */

const fs = require("fs");
const path = require("path");
const { exec, execSync } = require("child_process");
const dns = require("dns").promises;
const https = require("https");
const http = require("http");
const { proto, generateWAMessageFromContent, prepareWAMessageMedia } = require("@whiskeysockets/baileys");
const { downloadTikTok } = require("./tiktokHelper");
const nineRouterHelper = require("./nineRouterHelper");
const userManager = require("./userManager");

function getBuffer(mediaUrl) {
    return new Promise((resolve, reject) => {
        if (!mediaUrl) {
            return reject(new Error("URL media tidak valid atau kosong"));
        }
        let urlStr = typeof mediaUrl === "string" ? mediaUrl : (mediaUrl.url || String(mediaUrl));
        if (!urlStr || typeof urlStr !== "string" || !urlStr.startsWith("http")) {
            return reject(new Error("URL media tidak valid: " + String(mediaUrl)));
        }
        const protocol = urlStr.startsWith("https") ? https : http;
        const req = protocol.get(urlStr, { timeout: 35000 }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return resolve(getBuffer(res.headers.location));
            }
            const chunks = [];
            res.on("data", chunk => chunks.push(chunk));
            res.on("end", () => resolve(Buffer.concat(chunks)));
        });
        req.on("error", reject);
        req.on("timeout", () => {
            req.destroy();
            reject(new Error("Timeout download media"));
        });
    });
}

// ----------------------------------------------------
// KATEGORI 1: MEDIA & AUDIO TOOLS
// ----------------------------------------------------

/**
 * .sound / .shazam <url_tiktok>
 * Deteksi judul lagu asli menggunakan shazamio lokal + kirim file MP3
 */
async function handleSoundCommand(sock, remoteJid, msg, text) {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    if (!urlMatch) {
        await sock.sendMessage(remoteJid, {
            text: `*Link TikTok Tidak Ditemukan*\n\nContoh:\n*.sound https://vt.tiktok.com/ZSgqMeUeL/*\natau\n*.shazam https://vt.tiktok.com/ZSgqMeUeL/*`
        }, { quoted: msg });
        return;
    }

    const url = urlMatch[0];
    try {
        await sock.sendMessage(remoteJid, { react: { text: "🔍", key: msg.key } });
    } catch (e) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `🔍 *Menganalisis audio & sidik jari sound TikTok...*`
    }, { quoted: msg });

    try {
        const ttData = await downloadTikTok(url);
        if (!ttData.music_info || !ttData.music_info.url) {
            throw new Error("Audio tidak ditemukan pada VT TikTok ini.");
        }

        const audioUrl = ttData.music_info.url;
        const audioBuf = await getBuffer(audioUrl);

        const tempAudioPath = path.join("/tmp", `sound_${Date.now()}.mp3`);
        fs.writeFileSync(tempAudioPath, audioBuf);

        // Eksekusi Shazam via Python shazamio lokal (Multi-segment & skew detection)
        let shazamResult = { found: false, title: null, artist: null, genre: null, timeskew: 0, frequencyskew: 0 };
        try {
            const pyScript = `
import asyncio, sys, json, os, subprocess
from shazamio import Shazam

async def check(path):
    s = Shazam()
    try:
        res = await s.recognize(path)
        matches = res.get('matches', [])
        track = res.get('track', {})
        if matches and track:
            m = matches[0]
            return {
                'found': True,
                'title': track.get('title'),
                'artist': track.get('subtitle'),
                'genre': track.get('genres', {}).get('primary', '-'),
                'timeskew': m.get('timeskew', 0),
                'frequencyskew': m.get('frequencyskew', 0)
            }
    except Exception:
        pass
    return {'found': False}

async def main(p):
    res = await check(p)
    if not res.get('found'):
        slice_p = p + '_slice.mp3'
        try:
            subprocess.run(['ffmpeg', '-y', '-i', p, '-ss', '5', '-t', '15', '-acodec', 'copy', slice_p],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            if os.path.exists(slice_p):
                res = await check(slice_p)
                os.remove(slice_p)
        except Exception:
            pass
    print(json.dumps(res))

asyncio.run(main(sys.argv[1]))
`;
            const pyOut = execSync(`python3 -c "${pyScript.replace(/"/g, '\\"')}" "${tempAudioPath}"`, {
                timeout: 20000
            }).toString().trim();
            shazamResult = JSON.parse(pyOut);
        } catch (e) {
            console.error("[SHAZAMIO ERROR]", e.message);
        }

        const musicInfo = ttData.music_info || {};
        const isOriginalSound = String(musicInfo.original).toLowerCase() === "yes" ||
                                (musicInfo.title && musicInfo.title.toLowerCase().startsWith("original sound"));
        const isOfficialMusic = String(musicInfo.copyright).toLowerCase() === "yes" || !isOriginalSound;

        let replyInfo = `🎵 *HASIL DETEKSI SOUND TIKTOK*\n\n`;

        if (isOfficialMusic && musicInfo.title && !musicInfo.title.toLowerCase().startsWith("original sound")) {
            replyInfo += `• *Tipe Audio:* 🏷️ *Lagu Resmi TikTok (Official Track)*\n`;
            replyInfo += `• *Judul Lagu:* *${musicInfo.title}*\n`;
            replyInfo += `• *Artis / Musisi:* *${musicInfo.author || "-"}*\n`;
            if (musicInfo.album && musicInfo.album !== "-") replyInfo += `• *Album:* ${musicInfo.album}\n`;
            replyInfo += `• *Kreator VT:* ${ttData.author?.nickname || ttData.author?.fullname || "-"}\n`;
            if (shazamResult.found && shazamResult.title) {
                replyInfo += `• *Verifikasi Shazam:* Cocok (*${shazamResult.title}* - ${shazamResult.artist})\n`;
            }
        } else {
            // Tipe Original Sound (User upload / edit / remix)
            replyInfo += `• *Tipe Audio:* 🎧 *Original Sound (Kreasi / Edit Kreator)*\n`;
            replyInfo += `• *Judul Sound TikTok:* ${musicInfo.title || "-"}\n`;
            replyInfo += `• *Kreator Sound:* ${musicInfo.author || "-"}\n`;
            replyInfo += `• *Kreator VT:* ${ttData.author?.nickname || ttData.author?.fullname || "-"}\n\n`;

            if (shazamResult.found && shazamResult.title) {
                let modNote = [];
                if (Math.abs(shazamResult.timeskew || 0) > 0.01) modNote.push("Sped-Up / Perubahan Tempo");
                if (Math.abs(shazamResult.frequencyskew || 0) > 0.01) modNote.push("Pitch Bergeser");

                replyInfo += `🔍 *Deteksi Sidik Jari (Shazam):*\n`;
                replyInfo += `• *Judul Lagu:* *${shazamResult.title}*\n`;
                replyInfo += `• *Artis / Musisi:* *${shazamResult.artist || "-"}*\n`;
                replyInfo += `• *Genre Musik:* ${shazamResult.genre || "-"}\n`;
                if (modNote.length > 0) {
                    replyInfo += `• *Indikasi:* ${modNote.join(", ")}\n`;
                }
                replyInfo += `\n⚠️ _Catatan: Sound ini diunggah sebagai 'Original Sound' oleh kreator TikTok. Jika audionya memuat voiceover/dialog atau menggunakan sampel beat umum, hasil Shazam dapat berupa kecocokan sampel loop (sample collision)._`;
            } else {
                replyInfo += `🔍 *Deteksi Sidik Jari (Shazam):*\n`;
                replyInfo += `• *Hasil:* Tidak ada lagu komersial yang cocok secara persis.\n`;
                replyInfo += `• *Indikasi:* Rekaman suara asli, dialog/voiceover kreator, atau remix unreleased tanpa sidik jari resmi.`;
            }
        }

        replyInfo += `\n\n_Audio sound otomatis terlampir di bawah 👇_`;

        // Update bubble wait message
        try {
            await sock.sendMessage(remoteJid, { text: replyInfo, edit: waitMsg.key });
        } catch (e) {
            await sock.sendMessage(remoteJid, { text: replyInfo }, { quoted: msg });
        }

        // Kirim file audio MP3
        await sock.sendMessage(remoteJid, {
            audio: audioBuf,
            mimetype: "audio/mp4",
            ptt: false
        }, { quoted: msg });

        try { fs.unlinkSync(tempAudioPath); } catch (e) {}
    } catch (err) {
        try {
            await sock.sendMessage(remoteJid, {
                text: `❌ *Gagal Mendeteksi Sound:*\n${err.message}`,
                edit: waitMsg.key
            });
        } catch (e) {
            await sock.sendMessage(remoteJid, { text: `❌ *Gagal Mendeteksi Sound:* ${err.message}` }, { quoted: msg });
        }
    }
}

/**
 * .ttmp3 <url_tiktok>
 * Unduh langsung audio MP3 dari TikTok
 */
async function handleTikTokMp3Command(sock, remoteJid, msg, text) {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    if (!urlMatch) {
        await sock.sendMessage(remoteJid, {
            text: `*Format Salah*\n\nContoh:\n*.ttmp3 https://vt.tiktok.com/ZSgqMeUeL/*`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "🎵", key: msg.key } });
        const ttData = await downloadTikTok(urlMatch[0]);
        if (!ttData.music_info || !ttData.music_info.url) {
            throw new Error("Audio tidak ditemukan pada VT TikTok ini.");
        }

        const audioBuf = await getBuffer(ttData.music_info.url);
        const caption = `🎵 *AUDIO TIKTOK BERHASIL DIUNDUH*\n\n• *Judul Sound:* ${ttData.music_info.title || "-"}\n• *Author:* ${ttData.music_info.author || "-"}`;

        await sock.sendMessage(remoteJid, {
            audio: audioBuf,
            mimetype: "audio/mp4",
            ptt: false
        }, { quoted: msg });

        await sock.sendMessage(remoteJid, { text: caption }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal mengambil audio TikTok: ${err.message}`
        }, { quoted: msg });
    }
}

/**
 * .ytdl / .ytmp3 <url_youtube>
 * Download audio atau video YouTube via yt-dlp lokal
 */
async function handleYtdlCommand(sock, remoteJid, msg, text, isAudioOnly = false) {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    if (!urlMatch) {
        await sock.sendMessage(remoteJid, {
            text: `*Link YouTube Tidak Ditemukan*\n\nContoh:\n*${isAudioOnly ? ".ytmp3" : ".ytdl"} https://youtu.be/xxxx*`
        }, { quoted: msg });
        return;
    }

    const url = urlMatch[0];
    try {
        await sock.sendMessage(remoteJid, { react: { text: "⏳", key: msg.key } });
    } catch (e) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `⏳ *Mengunduh ${isAudioOnly ? "audio MP3" : "video"} dari YouTube...*`
    }, { quoted: msg });

    const ytdlBin = "/home/rdev/.local/bin/yt-dlp";
    const ext = isAudioOnly ? "mp3" : "mp4";
    const outTemplate = path.join("/tmp", `yt_${Date.now()}.%(ext)s`);

    let cmd = "";
    if (isAudioOnly) {
        cmd = `${ytdlBin} -x --audio-format mp3 -o "${outTemplate}" --max-filesize 45M --no-playlist "${url}"`;
    } else {
        cmd = `${ytdlBin} -f "mp4[height<=720]/best[ext=mp4]/best" -o "${outTemplate}" --max-filesize 70M --no-playlist "${url}"`;
    }

    exec(cmd, { timeout: 90000 }, async (err, stdout, stderr) => {
        if (err) {
            try {
                await sock.sendMessage(remoteJid, {
                    text: `❌ *Gagal mengunduh YouTube:*\n${err.message}`,
                    edit: waitMsg.key
                });
            } catch (e) {}
            return;
        }

        // Cari file yang dihasilkan
        try {
            const files = fs.readdirSync("/tmp").filter(f => f.startsWith("yt_") && (f.endsWith(".mp3") || f.endsWith(".mp4")));
            if (files.length === 0) {
                throw new Error("File output tidak ditemukan.");
            }

            const targetFile = path.join("/tmp", files[0]);
            const fileBuf = fs.readFileSync(targetFile);

            if (isAudioOnly) {
                await sock.sendMessage(remoteJid, {
                    audio: fileBuf,
                    mimetype: "audio/mp4",
                    ptt: false
                }, { quoted: msg });
            } else {
                await sock.sendMessage(remoteJid, {
                    video: fileBuf,
                    mimetype: "video/mp4",
                    caption: `🎬 *YouTube Video Berhasil Diunduh*`
                }, { quoted: msg });
            }

            try {
                await sock.sendMessage(remoteJid, {
                    text: `Selesai diunduh!`,
                    edit: waitMsg.key
                });
            } catch (e) {}

            try { fs.unlinkSync(targetFile); } catch (e) {}
        } catch (sendErr) {
            await sock.sendMessage(remoteJid, {
                text: `❌ Gagal mengirim file: ${sendErr.message}`,
                edit: waitMsg.key
            });
        }
    });
}

// ----------------------------------------------------
// KATEGORI 2: DEVOPS & KONTROL VPS
// ----------------------------------------------------

/**
 * .status / .pm2
 * Ringkasan instan kondisi wa-bot di PM2 & load VPS (< 0.2 detik)
 */
async function handleStatusCommand(sock, remoteJid, msg) {
    try {
        let pm2Info = null;
        try {
            const jlistRaw = execSync("pm2 jlist 2>/dev/null").toString().trim();
            const list = JSON.parse(jlistRaw);
            pm2Info = list.find(p => p.name === "wa-bot") || list[0];
        } catch (e) {}

        const uptime = execSync("uptime -p").toString().replace(/^up\s+/i, "").trim();
        const load = execSync("uptime | awk -F'load average:' '{ print $2 }'").toString().trim();
        const freeMem = execSync("free -h | awk '/^Mem:/ {print $2, $3, $7}'").toString().trim().split(/\s+/);
        const diskRaw = execSync("df -h / | awk 'NR==2 {print $2, $3, $4, $5}'").toString().trim().split(/\s+/);

        let statusText = `📊 *STATUS KONTROL VPS & WA-BOT*

*1. WA-BOT DAEMON (PM2)*
• Status      : *${pm2Info ? pm2Info.pm2_env.status.toUpperCase() : "ONLINE"}*
• Memory Bot  : ${pm2Info ? (pm2Info.monit.memory / 1024 / 1024).toFixed(1) + " MB" : "-"}
• CPU Bot     : ${pm2Info ? pm2Info.monit.cpu + "%" : "0%"}
• Restarts    : ${pm2Info ? pm2Info.pm2_env.restart_time : "0"} kali
• Bot Uptime  : ${pm2Info ? Math.round((Date.now() - pm2Info.pm2_env.pm_uptime) / 60000) + " menit" : "-"}

*2. VPS RESOURCES*
• Uptime Host : ${uptime}
• Load Avg    : ${load}
• RAM Used    : ${freeMem[1]} / ${freeMem[0]} (Sisa: ${freeMem[2]})
• Disk Used   : ${diskRaw[1]} / ${diskRaw[0]} (Sisa: ${diskRaw[2]} - ${diskRaw[3]})

_Sistem berjalan normal & stabil._`;

        await sock.sendMessage(remoteJid, { text: statusText }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal membaca status: ${err.message}`
        }, { quoted: msg });
    }
}

/**
 * .restart
 * Restart wa-bot via PM2 (Khusus Owner)
 */
async function handleRestartCommand(sock, remoteJid, msg, isOwner, activeProjects = null) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Perintah ini hanya dapat dijalankan oleh Tuan Rahmat (Owner).`
        }, { quoted: msg });
        return;
    }

    // Pengamanan: Jangan restart PM2 jika masih ada task aktif berjalan
    if (activeProjects && activeProjects.size > 0) {
        await sock.sendMessage(remoteJid, {
            text: `⚠️ *RESTART DITANGGUHKAN*\n\nSaat ini masih ada *${activeProjects.size} task / pekerjaan agen* yang sedang berjalan di background.\n\nRestart PM2 tidak dapat dijalankan saat task aktif agar proses tidak terputus di tengah jalan. Tunggu hingga selesai atau gunakan perintah *.stop* terlebih dahulu!`
        }, { quoted: msg });
        return;
    }

    await sock.sendMessage(remoteJid, {
        text: `🔄 *MEMULAI RESTART WA-BOT VIA PM2...*\n\n_Proses akan online kembali dalam 3-5 detik._`
    }, { quoted: msg });

    setTimeout(() => {
        try {
            execSync("pm2 restart wa-bot");
        } catch (e) {
            console.error("Restart error:", e.message);
        }
    }, 1000);
}

/**
 * .reload / .hotreload
 * Hot reload seluruh helper & modul tanpa memutus koneksi WhatsApp atau merestart PM2 (Khusus Owner)
 */
async function handleReloadCommand(sock, remoteJid, msg, isOwner) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Perintah ini hanya dapat dijalankan oleh Tuan Rahmat (Owner).`
        }, { quoted: msg });
        return;
    }

    try {
        const hotReloader = require("./hotReloader");
        const results = hotReloader.reloadAll();

        let report = `⚡ *HOT RELOAD SYSTEM* ⚡\n\n`;
        report += `Semua modul telah dimuat ulang ke memori secara instan tanpa menyentuh PM2 atau memutus koneksi WhatsApp!\n\n`;
        report += `*Daftar Modul Ter-reload:*\n`;
        results.forEach(r => {
            report += `> ${r.success ? "✅" : "❌"} *${r.file}* (Reload #${r.reloadCount})\n`;
        });
        report += `\n_Status: 100% Online & Aktif • Bebas Interupsi Task_`;

        await sock.sendMessage(remoteJid, {
            text: report
        }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal hot reload: ${err.message}`
        }, { quoted: msg });
    }
}

/**
 * .pm2 logs / pm2 logs
 * Menampilkan 20 baris log terakhir wa-bot (Khusus Owner)
 */
async function handlePm2LogsCommand(sock, remoteJid, msg, isOwner) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Perintah ini hanya dapat dijalankan oleh Tuan Rahmat (Owner).`
        }, { quoted: msg });
        return;
    }
    try {
        const outLog = execSync("tail -n 25 /home/rdev/.pm2/logs/wa-bot-out.log 2>/dev/null").toString().trim();
        const errLog = execSync("tail -n 15 /home/rdev/.pm2/logs/wa-bot-error.log 2>/dev/null").toString().trim();
        let reply = `📋 *LOG PROSES WA-BOT (PM2)*\n\n`;
        if (errLog) {
            reply += `⚠️ *Recent Errors:*\n\`\`\`\n${errLog.substring(0, 800)}\n\`\`\`\n\n`;
        }
        reply += `📄 *Recent Output:*\n\`\`\`\n${outLog.substring(outLog.length - 1200)}\n\`\`\``;
        await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
    } catch (e) {
        await sock.sendMessage(remoteJid, { text: `❌ Gagal membaca log PM2: ${e.message}` }, { quoted: msg });
    }
}

/**
 * .top
 * Tampilkan 5 proses terberat pemakan resource di VPS
 */
async function handleTopCommand(sock, remoteJid, msg) {
    try {
        const topRaw = execSync("ps aux --sort=-%mem | head -n 6 | awk 'NR>1 {printf \"• %-10s | CPU: %-4s | RAM: %-4s | %s\\n\", $1, $3\"%\", $4\"%\", $11}'").toString().trim();
        const topCpu = execSync("ps aux --sort=-%cpu | head -n 6 | awk 'NR>1 {printf \"• %-10s | CPU: %-4s | RAM: %-4s | %s\\n\", $1, $3\"%\", $4\"%\", $11}'").toString().trim();

        let reply = `⚡ *TOP 5 PROSES TERBERAT DI VPS*

*Berdasarkan Penggunaan RAM:*
\`\`\`
${topRaw}
\`\`\`

*Berdasarkan Penggunaan CPU:*
\`\`\`
${topCpu}
\`\`\``;

        await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(remoteJid, { text: `❌ Gagal mengambil proses: ${err.message}` }, { quoted: msg });
    }
}

/**
 * .ping
 * Cek respon cepat bot & waktu server
 */
async function handlePingCommand(sock, remoteJid, msg, startTime) {
    const delta = Date.now() - startTime;
    const dateStr = new Date().toLocaleTimeString("id-ID");
    const reply = `⚡ *PONG!*
• Respon Bot : *${delta} ms*
• Waktu VPS  : ${dateStr}
• Status     : *Aktif & Siap Siaga*`;
    await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
}

// ----------------------------------------------------
// KATEGORI 4: UTILITAS HARIAN & VISUAL CONVERTER
// ----------------------------------------------------

/**
 * .ss <url_website>
 * Ambil full screenshot website live via Playwright
 */
async function handleScreenshotCommand(sock, remoteJid, msg, text) {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    let targetUrl = urlMatch ? urlMatch[0] : text.replace(/^\.ss\s*/i, "").trim();

    if (!targetUrl) {
        await sock.sendMessage(remoteJid, {
            text: `*URL Tidak Ditemukan*\n\nContoh:\n*.ss https://rhmt.biz.id*`
        }, { quoted: msg });
        return;
    }

    if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
        targetUrl = "https://" + targetUrl;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "📸", key: msg.key } });
    } catch (e) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `📸 *Mengambil screenshot dari:* ${targetUrl}...`
    }, { quoted: msg });

    const outPath = path.join("/tmp", `ss_${Date.now()}.png`);
    const pyScript = `
import asyncio, sys
from playwright.async_api import async_playwright

async def run(url, out_path):
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=['--no-sandbox', '--disable-setuid-sandbox'])
        page = await browser.new_page(viewport={'width': 1280, 'height': 800})
        await page.goto(url, timeout=25000, wait_until='networkidle')
        await page.screenshot(path=out_path, full_page=False)
        await browser.close()

asyncio.run(run(sys.argv[1], sys.argv[2]))
`;

    exec(`python3 -c "${pyScript.replace(/"/g, '\\"')}" "${targetUrl}" "${outPath}"`, { timeout: 35000 }, async (err) => {
        if (err || !fs.existsSync(outPath)) {
            try {
                await sock.sendMessage(remoteJid, {
                    text: `❌ Gagal mengambil screenshot: ${err ? err.message : "Halaman tidak dapat diakses"}`,
                    edit: waitMsg.key
                });
            } catch (e) {}
            return;
        }

        try {
            const buf = fs.readFileSync(outPath);
            await sock.sendMessage(remoteJid, {
                image: buf,
                caption: `📸 *Tangkapan Layar Live Web:*\n${targetUrl}`
            }, { quoted: msg });

            try {
                await sock.sendMessage(remoteJid, { delete: waitMsg.key });
            } catch (e) {}

            try { fs.unlinkSync(outPath); } catch (e) {}
        } catch (e2) {}
    });
}

/**
 * .dns / .ip <domain>
 * Resolusi DNS instan (< 10ms)
 */
async function handleDnsCommand(sock, remoteJid, msg, text) {
    const raw = text.replace(/^\.(dns|ip)\s*/i, "").trim();
    const cleanDomain = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();

    if (!cleanDomain) {
        await sock.sendMessage(remoteJid, {
            text: `*Domain Tidak Ditemukan*\n\nContoh:\n*.dns rhmt.biz.id*`
        }, { quoted: msg });
        return;
    }

    try {
        const aRecords = await dns.resolve4(cleanDomain).catch(() => []);
        const aaaaRecords = await dns.resolve6(cleanDomain).catch(() => []);
        const mxRecords = await dns.resolveMx(cleanDomain).catch(() => []);
        const nsRecords = await dns.resolveNs(cleanDomain).catch(() => []);

        let reply = `🌐 *HASIL RESOLUSI DNS: ${cleanDomain.toUpperCase()}*

• *IPv4 (A Record):*
${aRecords.length > 0 ? aRecords.map(ip => `  > ${ip}`).join("\n") : "  > Tidak ditemukan"}

• *IPv6 (AAAA Record):*
${aaaaRecords.length > 0 ? aaaaRecords.map(ip => `  > ${ip}`).join("\n") : "  > Tidak ditemukan"}

• *Name Servers (NS):*
${nsRecords.length > 0 ? nsRecords.map(ns => `  > ${ns}`).join("\n") : "  > -"}

• *Mail Server (MX):*
${mxRecords.length > 0 ? mxRecords.map(mx => `  > ${mx.exchange} (Prio: ${mx.priority})`).join("\n") : "  > -"}`;

        await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal resolusi DNS untuk ${cleanDomain}: ${err.message}`
        }, { quoted: msg });
    }
}

function unwrapMessage(msgObj) {
    if (!msgObj) return null;
    let curr = msgObj;
    while (
        curr.ephemeralMessage ||
        curr.viewOnceMessage ||
        curr.viewOnceMessageV2 ||
        curr.viewOnceMessageV2Extension ||
        curr.documentWithCaptionMessage
    ) {
        curr = (
            curr.ephemeralMessage ||
            curr.viewOnceMessage ||
            curr.viewOnceMessageV2 ||
            curr.viewOnceMessageV2Extension ||
            curr.documentWithCaptionMessage
        ).message;
        if (!curr) break;
    }
    return curr;
}

function extractContextAndQuoted(msg) {
    const actualMsg = unwrapMessage(msg?.message);
    const contextInfo =
        actualMsg?.extendedTextMessage?.contextInfo ||
        actualMsg?.imageMessage?.contextInfo ||
        actualMsg?.videoMessage?.contextInfo ||
        actualMsg?.documentMessage?.contextInfo ||
        actualMsg?.stickerMessage?.contextInfo ||
        msg?.message?.extendedTextMessage?.contextInfo;
    const rawQuoted = contextInfo?.quotedMessage;
    const quotedMsg = unwrapMessage(rawQuoted);
    return { actualMsg, contextInfo, quotedMsg };
}

function isVideoMediaMessage(m) {
    if (!m) return false;
    if (m.videoMessage) return true;
    const doc = m.documentMessage;
    if (doc) {
        const mime = (doc.mimetype || "").toLowerCase();
        const fname = (doc.fileName || "").toLowerCase();
        if (mime.startsWith("video/")) return true;
        if (/\.(mp4|mov|mkv|webm|avi|m4v|3gp)$/i.test(fname)) return true;
    }
    return false;
}

function isImageMediaMessage(m) {
    if (!m) return false;
    if (m.imageMessage) return true;
    const doc = m.documentMessage;
    if (doc) {
        const mime = (doc.mimetype || "").toLowerCase();
        const fname = (doc.fileName || "").toLowerCase();
        if (mime.startsWith("image/")) return true;
        if (/\.(jpg|jpeg|png|webp|bmp)$/i.test(fname)) return true;
    }
    return false;
}

/**
 * .toimg / .topng
 * Konversi stiker WhatsApp ke file gambar biasa
 */
async function handleToImgCommand(sock, remoteJid, msg, downloadMediaMessage, pino) {
    const { actualMsg, quotedMsg } = extractContextAndQuoted(msg);
    const isQuotedSticker = quotedMsg?.stickerMessage;
    const isSelfSticker = actualMsg?.stickerMessage;

    if (!isQuotedSticker && !isSelfSticker) {
        await sock.sendMessage(remoteJid, {
            text: `*Stiker Tidak Ditemukan*\n\nBalas (*reply*) stiker yang ingin dikonversi dengan perintah *.toimg*`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "🖼️", key: msg.key } });

        const targetMsg = isQuotedSticker ? { message: quotedMsg } : { message: actualMsg };
        const stickerBuf = await downloadMediaMessage(
            targetMsg,
            "buffer",
            {},
            { logger: pino({ level: "silent" }) }
        );

        const tempWebp = path.join("/tmp", `stk_${Date.now()}.webp`);
        const tempPng = path.join("/tmp", `img_${Date.now()}.png`);
        fs.writeFileSync(tempWebp, stickerBuf);

        // Konversi WebP ke PNG via ffmpeg
        execSync(`ffmpeg -i "${tempWebp}" -vcodec png "${tempPng}" -y`);

        const pngBuf = fs.readFileSync(tempPng);
        await sock.sendMessage(remoteJid, {
            image: pngBuf,
            caption: `🖼️ *Stiker Berhasil Dikonversi ke Gambar*`
        }, { quoted: msg });

        try { fs.unlinkSync(tempWebp); } catch (e) {}
        try { fs.unlinkSync(tempPng); } catch (e) {}
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal mengonversi stiker: ${err.message}`
        }, { quoted: msg });
    }
}

/**
 * .hd / .remini / .enhance
 * Tingkatkan kualitas & resolusi gambar via ezenhancer.ai API
 */
async function enhanceImageWithEzenhancer(buffer) {
    const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    const blob = new Blob([buffer], { type: "image/jpeg" });
    const formData = new FormData();
    formData.append("original_image_file", blob, "image.jpg");

    const createRes = await fetch("https://api.ezenhancer.ai/api/web/v1/image-enhance/create-job", {
        method: "POST",
        body: formData,
        headers: {
            "User-Agent": UA,
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
            "Origin": "https://ezenhancer.ai",
            "Referer": "https://ezenhancer.ai/",
            "Connection": "keep-alive"
        }
    });

    const createData = await createRes.json();
    const jobId = createData?.result?.job_id;
    if (!jobId) {
        throw new Error(createData?.message?.id || createData?.message?.en || "Gagal membuat job enhancement di ezenhancer");
    }

    for (let i = 0; i < 25; i++) {
        await new Promise(r => setTimeout(r, 2500));
        const statusRes = await fetch(`https://api.ezenhancer.ai/api/web/v1/image-enhance/get-job/${jobId}`, {
            headers: {
                "User-Agent": UA,
                "Accept": "application/json, text/plain, */*",
                "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
                "Referer": "https://ezenhancer.ai/",
                "Connection": "keep-alive"
            }
        });
        const statusData = await statusRes.json();
        const jobResult = statusData?.result;

        if (jobResult?.status === 1) {
            const outUrl = Array.isArray(jobResult.output_url) ? jobResult.output_url[0] : jobResult.output_url;
            if (!outUrl) throw new Error("Output image URL kosong dari server");
            const imgRes = await fetch(outUrl);
            return Buffer.from(await imgRes.arrayBuffer());
        }

        if (jobResult?.status !== 0) {
            throw new Error(`Gagal memproses gambar (status code: ${jobResult?.status})`);
        }
    }
    throw new Error("Waktu proses enhancement melebihi batas (timeout)");
}

async function handleHdCommand(sock, remoteJid, msg, downloadMediaMessage, pino, rawText = "", isOwner = false, senderNum = "") {
    const { actualMsg, quotedMsg } = extractContextAndQuoted(msg);
    const isQuotedVideo = isVideoMediaMessage(quotedMsg);
    const isSelfVideo = isVideoMediaMessage(actualMsg);

    // Jika target adalah video, alihkan langsung ke HD Status Optimizer!
    if (isQuotedVideo || isSelfVideo) {
        return handleHdStatusCommand(sock, remoteJid, msg, downloadMediaMessage, pino, rawText, isOwner, senderNum);
    }

    const isQuotedImage = isImageMediaMessage(quotedMsg);
    const isSelfImage = isImageMediaMessage(actualMsg);

    if (!isQuotedImage && !isSelfImage) {
        await sock.sendMessage(remoteJid, {
            text: `🖼️ *Gambar/Video Tidak Ditemukan*\n\n• Balas (*reply*) foto dengan *.hd* untuk mempertajam resolusi via AI.\n• Balas (*reply*) video dengan *.hd* atau *.hdstatus* untuk optimasi HD WhatsApp Status anti-buram (hingga 90 detik)!`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "⏳", key: msg.key } });
    } catch (_) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `✨ *Sedang meningkatkan kualitas & resolusi gambar ke HD...*\n_Memproses via ezenhancer.ai (~5-10 detik)..._`
    }, { quoted: msg });

    try {
        const targetMsg = isQuotedImage ? { message: quotedMsg } : { message: actualMsg };
        const imgBuf = await downloadMediaMessage(
            targetMsg,
            "buffer",
            {},
            { logger: pino({ level: "silent" }) }
        );

        const enhancedBuf = await enhanceImageWithEzenhancer(imgBuf);

        await sock.sendMessage(remoteJid, {
            image: enhancedBuf,
            caption: `✨ *HD Image Enhancer Berhasil!*\n\n✦ *Base:* ezenhancer.ai\n✦ *Resolusi:* HD Ultra Upscaled\n✦ *Credit:* kyynhz\n\n_Gambar berhasil dipertajam dan ditingkatkan kualitasnya._`
        }, { quoted: msg });

        try {
            await sock.sendMessage(remoteJid, { delete: waitMsg.key });
        } catch (_) {}
        try {
            await sock.sendMessage(remoteJid, { react: { text: "✅", key: msg.key } });
        } catch (_) {}
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal meningkatkan kualitas gambar: ${err.message}`,
            edit: waitMsg.key
        });
        try {
            await sock.sendMessage(remoteJid, { react: { text: "❌", key: msg.key } });
        } catch (_) {}
    }
}

/**
 * Helper async runner for FFmpeg / external commands
 */
function runCommandAsync(cmd, options = {}) {
    return new Promise((resolve, reject) => {
        exec(cmd, { maxBuffer: 15 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
            if (error) {
                return reject(new Error(stderr || error.message));
            }
            resolve({ stdout, stderr });
        });
    });
}

/**
 * .hdstatus / .clearstatus / .purestatus / .swhd
 * Mengoptimasi video/foto agar lolos kompresi agresif WhatsApp Status
 * Support hingga 90 detik per part & auto-split otomatis untuk video panjang!
 */
async function handleHdStatusCommand(sock, remoteJid, msg, downloadMediaMessage, pino, rawText = "", isOwner = false, senderNum = "") {
    const senderJid = msg.key?.participant || remoteJid;
    const cleanSender = (senderNum || senderJid || "").replace(/[^0-9]/g, "");
    const hasAccess = isOwner || userManager.isPublicMode() || userManager.canUserAccess(cleanSender, "swhd");

    if (!hasAccess) {
        await sock.sendMessage(remoteJid, {
            text: `⛔ *AKSES KHUSUS*\n\nFitur HD Status (Clear Status Engine / swhd) ini dikunci dan hanya dapat digunakan oleh Owner (Tuan Rahmat) atau pengguna yang telah diberi izin akses.`
        }, { quoted: msg });
        return;
    }

    const { actualMsg, quotedMsg } = extractContextAndQuoted(msg);

    const isQuotedVideo = isVideoMediaMessage(quotedMsg);
    const isSelfVideo = isVideoMediaMessage(actualMsg);
    const isQuotedImage = isImageMediaMessage(quotedMsg);
    const isSelfImage = isImageMediaMessage(actualMsg);

    if (!isQuotedVideo && !isSelfVideo && !isQuotedImage && !isSelfImage) {
        await sock.sendMessage(remoteJid, {
            text: `📹 *HD STATUS OPTIMIZER (CLEAR STATUS ENGINE)*\n\nOptimasi video atau foto agar tampil *Super Jernih (Anti-Pecah)* di Status/Story WhatsApp tanpa terkena kompresi server WhatsApp!\n\n*Fitur Utama:*\n• Durasi penuh hingga *90 detik* (1 menit 30 detik)\n• *Auto-Split otomatis* jika video lebih dari 90 detik (Part 1, Part 2, dst.)\n• Dynamic Bitrate Calculation & FastStart Container\n• Tanpa watermark & bebas langganan\n\n*Cara Penggunaan:*\n1. Kirim video (atau balas video/file dokumen video) dengan caption:\n   👉 *.hdstatus* (atau *.swhd* / *.clearstatus*)\n2. Bisa pilih durasi potong khusus jika mau:\n   👉 *.hdstatus 30* (potong per 30 detik)\n   👉 *.hdstatus 60* (potong per 60 detik)\n   👉 *.hdstatus 90* (standar status WA 90 detik)\n3. Setelah video diterima, klik tombol *Forward (Teruskan)* ➡️ Pilih *Status Saya*!`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "⏳", key: msg.key } });
    } catch (_) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `⏳ *Sedang mengunduh dan menganalisis media untuk optimasi HD Status...*`
    }, { quoted: msg });

    const randId = Date.now() + "_" + Math.floor(Math.random() * 10000);
    const tempFiles = [];

    try {
        const targetMsg = (isQuotedVideo || isQuotedImage) ? { message: quotedMsg } : { message: actualMsg };
        const mediaBuf = await downloadMediaMessage(
            targetMsg,
            "buffer",
            {},
            { logger: pino({ level: "silent" }) }
        );

        if (!mediaBuf || mediaBuf.length === 0) {
            throw new Error("Gagal mengunduh file media atau media kosong");
        }

        // KASUS 1: MEDIA FOTO / GAMBAR
        if ((isQuotedImage || isSelfImage) && !isQuotedVideo && !isSelfVideo) {
            const tempInImg = path.join("/tmp", `hdstatus_img_in_${randId}.jpg`);
            const tempOutImg = path.join("/tmp", `hdstatus_img_out_${randId}.jpg`);
            tempFiles.push(tempInImg, tempOutImg);
            fs.writeFileSync(tempInImg, mediaBuf);

            await runCommandAsync(`ffmpeg -y -i "${tempInImg}" -vf "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black" -q:v 2 "${tempOutImg}"`);
            const imgStat = fs.statSync(tempOutImg);

            await sock.sendMessage(remoteJid, {
                image: fs.readFileSync(tempOutImg),
                caption: `✨ *HD PHOTO STATUS SIAP DIPASANG!* 📸\n\n• *Resolusi:* 1080x1920 (Standard HD Story 9:16)\n• *Ukuran:* ${(imgStat.size / 1024).toFixed(1)} KB\n• *Format:* Clean High Quality JPEG\n\n💡 *Trik Anti-Buram WhatsApp:*\nKlik tombol *Forward (Teruskan)* pada foto ini ➡️ Pilih *Status Saya*!`
            }, { quoted: msg });

            try { await sock.sendMessage(remoteJid, { delete: waitMsg.key }); } catch (_) {}
            try { await sock.sendMessage(remoteJid, { react: { text: "✅", key: msg.key } }); } catch (_) {}
            return;
        }

        // KASUS 2: MEDIA VIDEO (UP TO 90s & AUTO-SPLIT)
        const tempInVid = path.join("/tmp", `hdstatus_in_${randId}.mp4`);
        tempFiles.push(tempInVid);
        fs.writeFileSync(tempInVid, mediaBuf);

        // Ambil metadata via ffprobe
        const probeCmd = `ffprobe -v error -select_streams v:0 -show_entries stream=width,height,duration,codec_name -show_entries format=duration,size -of json "${tempInVid}"`;
        const { stdout: probeOut } = await runCommandAsync(probeCmd);
        const probeData = JSON.parse(probeOut || "{}");
        const stream = probeData.streams?.[0] || {};
        const format = probeData.format || {};
        const duration = parseFloat(stream.duration || format.duration || 0);

        // Cek audio stream
        let hasAudio = false;
        try {
            const audioProbe = await runCommandAsync(`ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of json "${tempInVid}"`);
            const audioData = JSON.parse(audioProbe.stdout || "{}");
            hasAudio = Boolean(audioData.streams && audioData.streams.length > 0);
        } catch (_) {}

        // Tentukan durasi split (default 90 detik)
        let splitDuration = 90;
        const durMatch = (rawText || "").match(/\b(15|30|45|60|75|90)\b/);
        if (durMatch) {
            splitDuration = parseInt(durMatch[1]);
        }

        const audioArg = hasAudio ? "-c:a aac -b:a 128k -ar 44100" : "-an";
        const videoFilter = "scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30";

        if (duration <= splitDuration) {
            // RENDER SINGLE VIDEO UTUH
            await sock.sendMessage(remoteJid, {
                text: `⚡ *Sedang merender video HD Status (Durasi: ${Math.round(duration)} detik)...*\n_Mengoptimasi bitrate H.264 High Profile & FastStart MP4..._`,
                edit: waitMsg.key
            });

            const tempOutVid = path.join("/tmp", `hdstatus_out_${randId}.mp4`);
            tempFiles.push(tempOutVid);

            const targetBitrateKbps = Math.min(2500, Math.max(800, Math.floor((15 * 8192) / Math.max(duration, 5)) - (hasAudio ? 128 : 0)));
            const ffmpegCmd = `ffmpeg -y -i "${tempInVid}" -vf "${videoFilter}" -c:v libx264 -preset fast -profile:v high -level:v 4.1 -crf 21 -maxrate ${targetBitrateKbps}k -bufsize ${targetBitrateKbps * 2}k -pix_fmt yuv420p ${audioArg} -movflags +faststart "${tempOutVid}"`;
            await runCommandAsync(ffmpegCmd);

            const outStat = fs.statSync(tempOutVid);
            await sock.sendMessage(remoteJid, {
                video: fs.readFileSync(tempOutVid),
                caption: `✨ *HD STATUS SIAP DIPASANG!* 🚀\n\n• *Durasi:* ${Math.round(duration)} detik\n• *Ukuran:* ${(outStat.size / (1024 * 1024)).toFixed(1)} MB\n• *Resolusi:* 720x1280 (HD 9:16 Compliant)\n• *Engine:* ClearStatus FastStart Profile\n\n💡 *Trik Anti-Buram WhatsApp:*\nKlik tombol *Forward (Teruskan)* pada video ini ➡️ Pilih *Status Saya*. Video akan langsung jernih tanpa dikompres hancur oleh WhatsApp!`,
                mimetype: "video/mp4"
            }, { quoted: msg });

        } else {
            // RENDER MULTIPLE PARTS (AUTO-SPLIT)
            const totalParts = Math.ceil(duration / splitDuration);
            await sock.sendMessage(remoteJid, {
                text: `✂️ *Video Panjang Terdeteksi (${Math.round(duration)} detik)*\n\nSedang mengoptimasi dan memotong video menjadi *${totalParts} Part* (maksimal ${splitDuration}s per part) agar muat di Status WhatsApp...`,
                edit: waitMsg.key
            });

            for (let i = 0; i < totalParts; i++) {
                const start = i * splitDuration;
                const currDur = Math.min(splitDuration, duration - start);
                const partOut = path.join("/tmp", `hdstatus_part_${randId}_${i + 1}.mp4`);
                tempFiles.push(partOut);

                const partBitrateKbps = Math.min(2500, Math.max(800, Math.floor((15 * 8192) / Math.max(currDur, 5)) - (hasAudio ? 128 : 0)));
                const splitCmd = `ffmpeg -y -ss ${start} -i "${tempInVid}" -t ${currDur} -vf "${videoFilter}" -c:v libx264 -preset fast -profile:v high -level:v 4.1 -crf 21 -maxrate ${partBitrateKbps}k -bufsize ${partBitrateKbps * 2}k -pix_fmt yuv420p ${audioArg} -movflags +faststart "${partOut}"`;
                await runCommandAsync(splitCmd);

                const pStat = fs.statSync(partOut);
                await sock.sendMessage(remoteJid, {
                    video: fs.readFileSync(partOut),
                    caption: `✨ *HD STATUS (Part ${i + 1}/${totalParts})*\n\n• *Durasi:* ${Math.round(currDur)}s (Detik ${Math.round(start)} - ${Math.round(start + currDur)})\n• *Ukuran:* ${(pStat.size / (1024 * 1024)).toFixed(1)} MB\n• *Format:* HD 720p 9:16 Compliant\n\n💡 *Trik:* Teruskan (*Forward*) part ini secara berurutan ke *Status Saya*!`,
                    mimetype: "video/mp4"
                }, { quoted: msg });
            }
        }

        try { await sock.sendMessage(remoteJid, { delete: waitMsg.key }); } catch (_) {}
        try { await sock.sendMessage(remoteJid, { react: { text: "✅", key: msg.key } }); } catch (_) {}

    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal memproses video HD Status: ${err.message}`,
            edit: waitMsg.key
        });
        try { await sock.sendMessage(remoteJid, { react: { text: "❌", key: msg.key } }); } catch (_) {}
    } finally {
        for (const f of tempFiles) {
            try {
                if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch (_) {}
        }
    }
}

/**
 * .img / .draw / .gambar <prompt>
 * Fast AI Image Generation via Pollinations AI (Diffusion Engine)
 * Menghasilkan gambar nyata resolusi tinggi dalam 5-10 detik (bukan coding PIL 10 menit!)
 */
async function handleGenerateImageCommand(sock, remoteJid, msg, text) {
    const prompt = text.replace(/^\.(img|draw|gambar|bikingambar|buatgambar)\s*/i, "").trim();
    if (!prompt) {
        await sock.sendMessage(remoteJid, {
            text: `🎨 *Format Salah*\n\nContoh:\n*.img anime girl with white hair and chess queen aesthetic, 8k wallpaper*\natau\n*.img pemandangan kota cyberpunk malam hari ultra HD*`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, { react: { text: "🎨", key: msg.key } });
    } catch (e) {}

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `🎨 *Sedang membuat visual AI dengan Diffusion Engine...*\nPrompt: _"${prompt}"_\n_Mohon tunggu sebentar (~5-10 detik)..._`
    }, { quoted: msg });

    try {
        const encodedPrompt = encodeURIComponent(prompt);
        const imageUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=1024&height=1024&nologo=true`;
        const imgBuf = await getBuffer(imageUrl);

        await sock.sendMessage(remoteJid, {
            image: imgBuf,
            caption: `🎨 *Hasil Gambar AI (Diffusion Engine)*\n\n• *Prompt:* "${prompt}"\n• *Waktu:* Selesai instan (~5-10 dtk)\n\n_💡 Tips: Beri deskripsi visual spesifik (bahasa Inggris/Indonesia) untuk hasil maksimal!_`
        }, { quoted: msg });

        try {
            await sock.sendMessage(remoteJid, { delete: waitMsg.key });
        } catch (e) {}
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal generate gambar: ${err.message}`,
            edit: waitMsg.key
        });
    }
}

/**
 * Helper scrape Pinterest Images & Pin URLs via Search
 */
function scrapePinterestImages(query) {
    return new Promise((resolve) => {
        const postData = "q=" + encodeURIComponent(query + " site:pinterest.com/pin/");
        const req = https.request("https://lite.duckduckgo.com/lite/", {
            method: "POST",
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                "Content-Type": "application/x-www-form-urlencoded",
                "Content-Length": postData.length
            }
        }, (res) => {
            let d = "";
            res.on("data", c => d += c);
            res.on("end", async () => {
                let matches = (d.match(/href="([^"]*pinterest\.com\/pin\/[^"]*)"/g) || [])
                    .map(h => h.replace(/^href="/, "").replace(/"$/, ""));
                
                // Jika kurang dari 5 hasil, coba tanpa site filter
                if (matches.length < 5) {
                    try {
                        const fallbackMatches = await new Promise(resFb => {
                            const pData2 = "q=" + encodeURIComponent(query + " pinterest");
                            const req2 = https.request("https://lite.duckduckgo.com/lite/", {
                                method: "POST",
                                headers: {
                                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                                    "Content-Type": "application/x-www-form-urlencoded",
                                    "Content-Length": pData2.length
                                }
                            }, (r2) => {
                                let d2 = "";
                                r2.on("data", c => d2 += c);
                                r2.on("end", () => {
                                    const m2 = (d2.match(/href="([^"]+pinterest\.com\/[^"]+)"/g) || [])
                                        .map(h => h.replace(/^href="/, "").replace(/"$/, ""));
                                    resFb(m2);
                                });
                            });
                            req2.on("error", () => resFb([]));
                            req2.write(pData2);
                            req2.end();
                        });
                        matches = [...matches, ...fallbackMatches];
                    } catch (e) {}
                }

                const pages = [...new Set(matches)].slice(0, 10);
                const results = await Promise.all(pages.map(pUrl => new Promise(resPin => {
                    https.get(pUrl, {
                        headers: { "User-Agent": "facebookexternalhit/1.1" },
                        timeout: 5000
                    }, (r) => {
                        let pageData = "";
                        r.on("data", c => pageData += c);
                        r.on("end", () => {
                            const m = pageData.match(/https:\/\/i\.pinimg\.com\/(?:736x|originals)\/[a-zA-Z0-9_\-\/]+\.(?:jpg|png|webp)/g) || [];
                            const filtered = m.filter(u => !u.includes("d53b014d86a6b6761bf649a0ed813c2b"));
                            resPin({ image: filtered[0] || null, url: pUrl });
                        });
                    }).on("error", () => resPin({ image: null, url: pUrl }));
                })));

                const valid = results.filter(x => x.image && x.image.startsWith("http"));
                // Hapus duplikat gambar
                const seen = new Set();
                const unique = [];
                for (const it of valid) {
                    if (!seen.has(it.image)) {
                        seen.add(it.image);
                        unique.push(it);
                    }
                }
                resolve(unique.slice(0, 10));
            });
        });
        req.on("error", () => resolve([]));
        req.write(postData);
        req.end();
    });
}

function fetchPageImages(pUrl) {
    return new Promise((resolve) => {
        https.get(pUrl, {
            headers: { "User-Agent": "facebookexternalhit/1.1" },
            timeout: 6000
        }, (res) => {
            let d = "";
            res.on("data", c => d += c);
            res.on("end", () => {
                const m = d.match(/https:\/\/i\.pinimg\.com\/(?:[0-9]+x|originals)\/[a-zA-Z0-9_\-\/]+\.(?:jpg|png|webp)/g) || [];
                const hd = m.map(u => u.replace(/\/(?:236x|474x)\//, "/736x/"));
                resolve([...new Set(hd)]);
            });
        }).on("error", () => resolve([]));
    });
}

/**
 * .pint / .pinterest <kata_kunci> (atau reply foto untuk reverse search)
 * Menampilkan hasil foto visual HD dalam format WhatsApp Carousel Interaktif
 */
async function handlePinterestCommand(sock, remoteJid, msg, text, downloadMediaMessage, pino) {
    const { actualMsg, quotedMsg } = extractContextAndQuoted(msg);
    const isQuotedImg = quotedMsg?.imageMessage;
    const isSelfImg = actualMsg?.imageMessage;

    let query = text.replace(/^\.(pint|pinterest|pin)\s*/i, "").trim();

    try {
        await sock.sendMessage(remoteJid, { react: { text: "📌", key: msg.key } });
    } catch (e) {}

    // KASUS 1: REVERSE IMAGE SEARCH JIKA ADA FOTO YANG DI-REPLY / DIKIRIM
    if (isQuotedImg || isSelfImg) {
        const waitMsg = await sock.sendMessage(remoteJid, {
            text: `| ▢ Mencari di Pinterest... ⌛`
        }, { quoted: msg });

        try {
            const imgCaption = quotedMsg?.caption || isQuotedImg?.caption || actualMsg?.imageMessage?.caption;
            if (!query && imgCaption) query = imgCaption.replace(/^\.(pint|pinterest|pin)\s*/i, "").trim();
            if (!query) query = "aesthetic wallpaper visual";
            let items = await scrapePinterestImages(query);

            if (!items || items.length === 0) {
                const fallbackRes = await fetchWallhavenImages(query);
                if (fallbackRes.length > 0) {
                    items = fallbackRes.map(url => ({ image: url, url: "https://wallhaven.cc" }));
                } else {
                    throw new Error("Tidak menemukan pin visual yang cocok.");
                }
            }

            await sendPinterestCarousel(sock, remoteJid, msg, items, query, waitMsg);
        } catch (err) {
            await sock.sendMessage(remoteJid, {
                text: `❌ Gagal memproses reverse Pinterest: ${err.message}`,
                edit: waitMsg.key
            });
        }
        return;
    }

    // KASUS 2: PENCARIAN TEKS PINTEREST
    if (!query) {
        await sock.sendMessage(remoteJid, {
            text: `📌 *PENCARIAN PINTEREST CAROUSEL*\n\n• *Cari Gambar:* Ketik *.pint <kata_kunci>*\n  _Contoh: .pin Hiyori shina_\n\n• *Reverse Image:* Balas / reply foto apa saja dengan *.pint*`
        }, { quoted: msg });
        return;
    }

    const waitMsg = await sock.sendMessage(remoteJid, {
        text: `| ▢ Mencari di Pinterest... ⌛`
    }, { quoted: msg });

    try {
        let items = await scrapePinterestImages(query);

        // Jika hasil Pinterest kurang dari 5, gabungkan dengan Wallhaven HD visual
        if (items.length < 5) {
            const extra = await fetchWallhavenImages(query);
            for (const exUrl of extra) {
                items.push({ image: exUrl, url: `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}` });
            }
            items = items.slice(0, 10);
        }

        if (items.length === 0) {
            throw new Error(`Tidak ditemukan hasil untuk "${query}". Coba kata kunci lain.`);
        }

        await sendPinterestCarousel(sock, remoteJid, msg, items, query, waitMsg);
    } catch (err) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal mengambil gambar Pinterest: ${err.message}`,
            edit: waitMsg.key
        });
    }
}

function fetchWallhavenImages(query) {
    return new Promise((resolve) => {
        const url = "https://wallhaven.cc/api/v1/search?q=" + encodeURIComponent(query);
        https.get(url, (res) => {
            let d = "";
            res.on("data", c => d += c);
            res.on("end", () => {
                try {
                    const j = JSON.parse(d);
                    const paths = (j.data || []).map(x => x.path).filter(Boolean);
                    resolve(paths.slice(0, 5));
                } catch (e) {
                    resolve([]);
                }
            });
        }).on("error", () => resolve([]));
    });
}

/**
 * Mengirim pesan Carousel Pinterest persis seperti format WhatsApp Interactive Carousel
 */
async function sendPinterestCarousel(sock, remoteJid, msg, items, query, waitMsg) {
    const total = Math.min(items.length, 10);
    const cards = [];

    for (let i = 0; i < total; i++) {
        try {
            const item = items[i];
            const slideIndex = i + 1;
            
            // Siapkan media: gunakan buffer jika tersedia agar upload Baileys stabil
            let mediaContent = { url: item.image };
            try {
                const buf = await getBuffer(item.image);
                if (buf && buf.length > 0) {
                    mediaContent = buf;
                }
            } catch (bufErr) {}

            const media = await prepareWAMessageMedia(
                { image: mediaContent },
                { upload: sock.waUploadToServer }
            );

            const isFirst = (i === 0);
            const cardBodyText = isFirst
                ? `| ❄️ PINTEREST SEARCH ❄️\n| ▢ Query: ${query}\n| ▢ Total: ${total} Pin\nL❄️`
                : `Pin ${slideIndex} dari ${total}`;

            cards.push({
                header: proto.Message.InteractiveMessage.Header.create({
                    title: "",
                    hasMediaAttachment: true,
                    imageMessage: media.imageMessage
                }),
                body: proto.Message.InteractiveMessage.Body.create({
                    text: cardBodyText
                }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                    text: `XPINTEREST-SLIDE (${slideIndex}/${total})`
                }),
                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                    buttons: [
                        {
                            name: "cta_url",
                            buttonParamsJson: JSON.stringify({
                                display_text: "Buka di Pinterest ↗️",
                                url: item.url || `https://www.pinterest.com/search/pins/?q=${encodeURIComponent(query)}`,
                                merchant_url: "https://www.pinterest.com"
                            })
                        }
                    ]
                })
            });
        } catch (cardErr) {
            console.error(`[CAROUSEL CARD ${i + 1} ERROR]`, cardErr.message);
        }
    }

    if (cards.length === 0) {
        throw new Error("Gagal memproses kartu media untuk carousel.");
    }

    try {
        const carouselMsg = generateWAMessageFromContent(remoteJid, {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2
                    },
                    interactiveMessage: proto.Message.InteractiveMessage.create({
                        body: proto.Message.InteractiveMessage.Body.create({
                            text: "XPINTEREST-CAROUSEL"
                        }),
                        carouselMessage: proto.Message.InteractiveMessage.CarouselMessage.create({
                            cards: cards,
                            messageVersion: 1
                        })
                    })
                }
            }
        }, { quoted: msg });

        await sock.relayMessage(remoteJid, carouselMsg.message, {
            messageId: carouselMsg.key.id
        });

        if (waitMsg && waitMsg.key) {
            try {
                await sock.sendMessage(remoteJid, { delete: waitMsg.key });
            } catch (e) {}
        }
    } catch (relayErr) {
        console.error("[CAROUSEL RELAY ERROR]", relayErr.message);
        if (waitMsg && waitMsg.key) {
            try {
                await sock.sendMessage(remoteJid, { delete: waitMsg.key });
            } catch (e) {}
        }
        // Fallback jika WhatsApp client tidak mendukung carousel message
        for (let i = 0; i < Math.min(items.length, 5); i++) {
            const buf = await getBuffer(items[i].image);
            await sock.sendMessage(remoteJid, {
                image: buf,
                caption: `📌 *HASIL PINTEREST (${i + 1}/${total})*\nQuery: ${query}\nLink: ${items[i].url}`
            }, { quoted: i === 0 ? msg : undefined });
            await new Promise(r => setTimeout(r, 600));
        }
    }
}

/**
 * handleTerminalCommand
 * Eksekusi Perintah Shell / Terminal Linux Langsung dari WhatsApp (Khusus Owner)
 * Trigger: $ <cmd>, > <cmd>, .sh <cmd>, .bash <cmd>, .terminal <cmd>, .exec <cmd>, pm2 <args>
 */
async function handleTerminalCommand(sock, remoteJid, msg, rawCommand, isOwner) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `❌ *Akses Ditolak*\nPerintah terminal Linux hanya dapat dieksekusi oleh Super-Admin Owner (Tuan Rahmat).`
        }, { quoted: msg });
        return;
    }

    // Bersihkan prefix ($ , > , .sh , .bash , .exec , .terminal )
    let command = rawCommand
        .replace(/^[\$>]\s*/i, "")
        .replace(/^\.(sh|bash|exec|cmd|terminal)\s*/i, "")
        .trim();

    if (!command) {
        await sock.sendMessage(remoteJid, {
            text: `ℹ️ *PENGGUNAAN TERMINAL PROMPT (BASH/LINUX)*\n\nEksekusi perintah terminal shell VPS langsung dari WhatsApp.\n\n*Format Perintah:*\n• \`$ <perintah>\`\n• \`> <perintah>\`\n• \`.sh <perintah>\`\n\n*Contoh:*\n• \`$ pm2 status\`\n• \`$ pm2 logs wa-bot --lines 20\`\n• \`$ df -h && free -m\`\n• \`$ git status\`\n• \`$ ls -la /home/rdev\`\n\n_Catatan: Output panjang otomatis dikirim sebagai berkas teks._`
        }, { quoted: msg });
        return;
    }

    // Intercept khusus 9router CLI agar ditangani modul native
    if (/^9router(\s+|$)/i.test(command) || /^9r(\s+|$)/i.test(command)) {
        return nineRouterHelper.handleNineRouterCommand(sock, remoteJid, msg, rawCommand, isOwner);
    }

    // Beri reaksi proses ⚡
    try {
        await sock.sendMessage(remoteJid, { react: { text: "⚡", key: msg.key } });
    } catch (_) {}

    // Kasus khusus: jika perintah merestart bot itu sendiri (pm2 restart wa-bot / pm2 restart 0)
    const isRestartingSelf = /(?:pm2\s+(?:restart|reload)\s+(?:wa-bot|0|all)|reboot)/i.test(command);
    if (isRestartingSelf) {
        await sock.sendMessage(remoteJid, {
            text: `⚡ *TERMINAL SHELL (VPS)*\n💻 \`$ ${command}\`\n\n🔄 *Memulai proses restart bot...*\n_Perintah diterima. Layanan akan restart dalam 2 detik dan online kembali._`
        }, { quoted: msg });

        setTimeout(() => {
            try {
                exec(command);
            } catch (e) {
                console.error("[TERMINAL RESTART ERR]", e);
            }
        }, 1500);
        return;
    }

    const execOptions = {
        cwd: "/home/rdev",
        timeout: 60000,
        maxBuffer: 10 * 1024 * 1024,
        shell: "/bin/bash",
        env: {
            ...process.env,
            PATH: `/home/rdev/.local/bin:/home/rdev/.bun/bin:${process.env.PATH}`
        }
    };

    exec(command, execOptions, async (error, stdout, stderr) => {
        const outStr = (stdout || "").trim();
        const errStr = (stderr || "").trim();

        let combined = "";
        if (outStr) combined += outStr;
        if (errStr) combined += (combined ? "\n\n[STDERR]:\n" : "") + errStr;

        if (!combined && !error) {
            combined = "(Perintah selesai dieksekusi tanpa keluaran output / exit code 0)";
        } else if (error && !combined) {
            combined = `Error (${error.code || "FAILED"}): ${error.message}`;
        }

        if (combined.length > 3000) {
            const preview = combined.substring(0, 1800);
            const remainingLines = combined.split("\n").length;
            const caption = `⚡ *TERMINAL SHELL (VPS)*\n💻 \`$ ${command}\`\n\n\`\`\`bash\n${preview}\n\`\`\`\n\n📄 _Output terlalu panjang (${combined.length} karakter / ${remainingLines} baris). File output lengkap terlampir di bawah 👇_`;

            try {
                const tempOutFile = path.join("/tmp", `terminal_output_${Date.now()}.txt`);
                fs.writeFileSync(tempOutFile, `COMMAND: $ ${command}\nWAKTU: ${new Date().toISOString()}\n\n=== OUTPUT LENGKAP ===\n\n${combined}`);

                const docBuffer = fs.readFileSync(tempOutFile);
                await sock.sendMessage(remoteJid, {
                    document: docBuffer,
                    fileName: "output_terminal.txt",
                    mimetype: "text/plain",
                    caption: caption
                }, { quoted: msg });

                try { fs.unlinkSync(tempOutFile); } catch (_) {}
            } catch (sendDocErr) {
                await sock.sendMessage(remoteJid, {
                    text: `⚡ *TERMINAL SHELL (VPS)*\n💻 \`$ ${command}\`\n\n\`\`\`bash\n${combined.substring(0, 3500)}\n...\n[Dipotong karena melebihi limit WA]\`\`\``
                }, { quoted: msg });
            }
        } else {
            const statusIcon = error ? "⚠️" : "⚡";
            const responseText = `${statusIcon} *TERMINAL SHELL (VPS)*\n💻 \`$ ${command}\`\n\n\`\`\`bash\n${combined}\n\`\`\``;
            await sock.sendMessage(remoteJid, { text: responseText }, { quoted: msg });
        }
    });
}

/**
 * .panduan / .cmd / .commands / .help txt
 * Mengirimkan dokumen teks PANDUAN_COMMAND_BOT.txt ke WhatsApp
 */
async function handlePanduanCommand(sock, remoteJid, msg) {
    const panduanPath = path.join(__dirname, "PANDUAN_COMMAND_BOT.txt");
    if (!fs.existsSync(panduanPath)) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Berkas panduan tidak ditemukan di server.`
        }, { quoted: msg });
        return;
    }

    try {
        const fileBuf = fs.readFileSync(panduanPath);
        await sock.sendMessage(remoteJid, {
            document: fileBuf,
            fileName: "PANDUAN_COMMAND_BOT.txt",
            mimetype: "text/plain",
            caption: `📖 *PANDUAN LENGKAP & KUMPULAN COMMAND BOT*\n\nTerlampir berkas teks panduan resmi untuk semua perintah Terminal Shell ($), Agent DevOps (.agen), Remotion (/remotion), AI Multimodal (.ai, .model), dan utilitas native VPS.\n\n_Buka berkas di atas untuk membaca panduan selengkapnya!_`
        }, { quoted: msg });
    } catch (e) {
        await sock.sendMessage(remoteJid, {
            text: `❌ Gagal mengirimkan dokumen panduan: ${e.message}`
        }, { quoted: msg });
    }
}

/**
 * handleNineRouterCommand
 * Mengelola 9Router AI Gateway & Token Saver langsung dari WhatsApp (.9r, .9router, .9ai)
 */
async function handleNineRouterCommand(sock, remoteJid, msg, rawText, isOwner) {
    return nineRouterHelper.handleNineRouterCommand(sock, remoteJid, msg, rawText, isOwner);
}

module.exports = {
    handleSoundCommand,
    handleTikTokMp3Command,
    handleYtdlCommand,
    handleStatusCommand,
    handlePm2LogsCommand,
    handleRestartCommand,
    handleReloadCommand,
    handleTopCommand,
    handlePingCommand,
    handleScreenshotCommand,
    handleDnsCommand,
    handleToImgCommand,
    handleHdCommand,
    handleHdStatusCommand,
    handleGenerateImageCommand,
    handlePinterestCommand,
    handleTerminalCommand,
    handlePanduanCommand,
    handleNineRouterCommand
};
