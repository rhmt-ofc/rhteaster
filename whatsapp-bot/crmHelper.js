/**
 * CRM (Create Run Message) & Message Runner Helper
 * Mendukung pembuatan script CRM dari quoted message dan eksekusi pesan interaktif via .run
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * Format Template Script CRM untuk Pesan Interaktif WhatsApp
 */
function generateCrmScript(rawTarget, msgType = "interactiveMessage") {
    let executeLogic = "";

    if (msgType === "interactiveMessage") {
        executeLogic = `
    // WhatsApp modern mewajibkan interactiveMessage dibungkus viewOnceMessage & binary node biz native_flow
    const secret = crypto.randomBytes(32);
    const interactiveTarget = rawMessage.interactiveMessage || rawMessage;
    const finalMessage = {
      messageContextInfo: {
        deviceListMetadata: {},
        deviceListMetadataVersion: 2,
        messageSecret: secret,
      },
      viewOnceMessage: {
        message: {
          messageContextInfo: {
            deviceListMetadata: {},
            deviceListMetadataVersion: 2,
            messageSecret: secret,
          },
          interactiveMessage: interactiveTarget,
        },
      },
    };

    const btns = interactiveTarget.nativeFlowMessage?.buttons || [];
    const firstBtnName = btns[0]?.name || "mixed";
    const hasMixedBtns = btns.some((b) => b.name !== firstBtnName);
    const flowName = hasMixedBtns ? "mixed" : firstBtnName;

    const additionalNodes = [
      {
        tag: "biz",
        attrs: {},
        content: [
          {
            tag: "interactive",
            attrs: {
              type: "native_flow",
              v: "1",
            },
            content: [
              {
                tag: "native_flow",
                attrs: {
                  v: "9",
                  name: flowName,
                },
              },
            ],
          },
        ],
      },
    ];

    const isGroup = targetJid && targetJid.endsWith("@g.us");
    if (!isGroup) {
      additionalNodes.push({ tag: "bot", attrs: { biz_bot: "1" } });
    }

    await sock.relayMessage(targetJid, finalMessage, { additionalNodes });`;
    } else {
        executeLogic = `
    await sock.sendMessage(targetJid, rawMessage);`;
    }

    return `/**
 * CRM (Create Run Message) Script
 * Target Message Type: ${msgType}
 * Generated: ${new Date().toISOString()}
 * 
 * Cara eksekusi: Reply file dokumen ini lalu ketik: .run
 */

const crypto = require("crypto");
let baileys;
try {
  baileys = require("@whiskeysockets/baileys");
} catch (_) {
  baileys = require("baileys");
}
const { generateWAMessageFromContent } = baileys;

module.exports = {
  name: "crm_message",
  type: "${msgType}",
  async execute(sock, m, { jid }) {
    const targetJid = jid || m.key.remoteJid;
    
    // Payload pesan asli yang dibungkus
    const rawMessage = ${JSON.stringify(rawTarget, null, 2)};
${executeLogic}
  }
};
`;
}

/**
 * Buat Payload Menu Interaktif Native Flow WhatsApp
 */
function createInteractiveMenuPayload(botName = "WhatsApp Agent Bot", ownerName = "Tuan Rahmat") {
    return {
        interactiveMessage: {
            header: {
                hasMediaAttachment: false,
                title: `🤖 SISTEM ASISTEN BOT`,
                subtitle: `Powered by Gemini 3.8 Flash • rhmt.biz.id`
            },
            body: {
                text: `> ʜᴀɪ @user, ᴡᴇʟᴄᴏᴍᴇ ᴛᴏ *${botName}* 👋

> ◦❒ sᴛᴀᴛᴜs       : *ᴏᴡɴᴇʀ*
> ◦❒ ᴜᴘᴛɪᴍᴇ       : ᴀᴋᴛɪғ
> ◦❒ ᴇɴɢɪɴᴇ       : *ɢᴇᴍɪɴɪ 3.8 ғʟᴀsʜ*
> ◦❒ ᴍᴏᴅᴇ         : ᴘᴜʙʟɪᴄ
> ◦❒ ᴘʀᴇғɪx       : *.* (dot)

> ◦❒ *ᴋᴀᴛᴇɢᴏʀɪ ғɪᴛᴜʀ*
> ◦❒ ai
> ◦❒ crm (.crm + .run)
> ◦❒ downloader
> ◦❒ media
> ◦❒ tools
> ◦❒ system
> ◦❒ owner

> ᴘɪʟɪʜ ᴋᴀᴛᴇɢᴏʀɪ ᴅɪ ᴛᴏᴍʙᴏʟ ʙᴀᴡᴀʜ, ᴀᴛᴀᴜ ᴋᴇᴛɪᴋ:
> .menu <kategori>
> .menu all`
            },
            footer: {
                text: `${botName} • Multi-Platform Assistant`
            },
            nativeFlowMessage: {
                buttons: [
                    {
                        name: "single_select",
                        buttonParamsJson: JSON.stringify({
                            title: "📋 Pilih Menu Bot",
                            sections: [
                                {
                                    title: "Informasi & Navigasi Bot",
                                    rows: [
                                        {
                                            title: "Owner Bot",
                                            id: ".owner",
                                            description: "Info pengembang & kontak pemilik bot"
                                        },
                                        {
                                            title: "Status Sistem & VPS",
                                            id: ".status",
                                            description: "Cek beban CPU, RAM, Uptime & PM2"
                                        },
                                        {
                                            title: "Semua Fitur Lengkap",
                                            id: ".menu all",
                                            description: "Tampilkan seluruh daftar perintah bot"
                                        }
                                    ]
                                },
                                {
                                    title: "Kategori Perintah",
                                    rows: [
                                        {
                                            title: "AI Assistant",
                                            id: ".menu ai",
                                            description: "Tanya Gemini AI, riset web & coding otonom"
                                        },
                                        {
                                            title: "CRM & Runner",
                                            id: ".menu crm",
                                            description: "Bungkus pesan (.crm) & eksekusi script (.run)"
                                        },
                                        {
                                            title: "Downloader",
                                            id: ".menu downloader",
                                            description: "Download TikTok, TikTok MP3, YouTube MP4/MP3"
                                        },
                                        {
                                            title: "Media & Stiker",
                                            id: ".menu media",
                                            description: "Diffusion AI (.img), ToImg PNG, Pinterest HD"
                                        },
                                        {
                                            title: "Tools & Utilitas",
                                            id: ".menu tools",
                                            description: "Live Screenshot Web (.ss), Cek DNS/MX (.dns)"
                                        },
                                        {
                                            title: "Sistem VPS",
                                            id: ".menu system",
                                            description: "Laporan harian VPS (.laporan), Top proses, Ping"
                                        },
                                        {
                                            title: "Owner & Super-Admin",
                                            id: ".menu owner",
                                            description: "Agen DevOps (.agen), switch akun, ganti model"
                                        }
                                    ]
                                }
                            ]
                        })
                    },
                    {
                        name: "cta_url",
                        buttonParamsJson: JSON.stringify({
                            display_text: "🌐 Portofolio Tuan",
                            url: "https://rhmt.biz.id"
                        })
                    }
                ],
                messageParamsJson: JSON.stringify({
                    bottom_sheet: {
                        in_thread_buttons_limit: 1,
                        list_title: "bottom_sheet",
                        button_title: botName
                    }
                })
            }
        }
    };
}

/**
 * Handler Perintah .crm (Create Run Message)
 */
async function handleCrmCommand(sock, remoteJid, msg, trimmed) {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo ||
                        msg.message?.imageMessage?.contextInfo ||
                        msg.message?.videoMessage?.contextInfo ||
                        msg.message?.documentMessage?.contextInfo ||
                        msg.message?.interactiveResponseMessage?.contextInfo;

    const quotedMsg = contextInfo?.quotedMessage;

    // Jika tidak quote pesan atau minta template menu
    const isMenuReq = trimmed.toLowerCase().includes("menu");
    if (!quotedMsg && !isMenuReq) {
        await sock.sendMessage(remoteJid, {
            text: `📦 *PANDUAN: .crm (Create Run Message)*

Fitur untuk mengekstrak dan membungkus pesan WhatsApp menjadi berkas script \`crm_message.js\` yang siap dijalankan dengan *.run*.

• *Cara Pakai:*
1. Balas (quote) pesan interaktif, list menu, tombol, gambar, atau teks.
2. Ketik *.crm*
3. Bot akan menghasilkan berkas \`crm_message.js\`.
4. Untuk mengeksekusi pesan tersebut, balas file tadi lalu ketik *.run*.

_Ketik *.crm menu* untuk membuat script CRM Menu Utama langsung._`
        }, { quoted: msg });
        return;
    }

    let targetPayload = null;
    let msgType = "interactiveMessage";

    if (isMenuReq && !quotedMsg) {
        targetPayload = createInteractiveMenuPayload();
        msgType = "interactiveMessage";
    } else {
        // Ekstrak unwrap message
        let curr = quotedMsg;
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

        msgType = Object.keys(curr)[0] || "interactiveMessage";
        targetPayload = curr;
    }

    const scriptContent = generateCrmScript(targetPayload, msgType);
    const scriptBuffer = Buffer.from(scriptContent, "utf-8");
    const sizeKb = (scriptBuffer.length / 1024).toFixed(1);

    await sock.sendMessage(remoteJid, {
        document: scriptBuffer,
        mimetype: "application/javascript",
        fileName: "crm_message.js",
        caption: `📦 *CRM (Create Run Message) Berhasil Dibuat!*

• *File:* \`crm_message.js\`
• *Tipe Pesan:* \`${msgType}\`
• *Ukuran:* ${sizeKb} KB

_Untuk menjalankan pesan ini, cukup reply file di atas lalu ketik \`.run\`._`
    }, { quoted: msg });
}

/**
 * Handler Perintah .run (Eksekusi Script CRM)
 */
async function handleRunCommand(sock, remoteJid, msg, isOwner, downloadMediaMessage, pino) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `⛔ *Akses Ditolak*\n\nFitur *.run* hanya dapat dijalankan oleh Owner demi keamanan server VPS.`
        }, { quoted: msg });
        return;
    }

    const contextInfo = msg.message?.extendedTextMessage?.contextInfo ||
                        msg.message?.imageMessage?.contextInfo ||
                        msg.message?.documentMessage?.contextInfo;
    const quotedMsg = contextInfo?.quotedMessage;

    if (!quotedMsg) {
        await sock.sendMessage(remoteJid, {
            text: `⚠️ *Cara Pakai .run:*\n\nBalas (quote) file dokumen script \`.js\` (seperti \`crm_message.js\`) lalu ketik *.run* untuk mengeksekusinya langsung ke chat.`
        }, { quoted: msg });
        return;
    }

    let actualQuoted = quotedMsg;
    while (
        actualQuoted.ephemeralMessage ||
        actualQuoted.viewOnceMessage ||
        actualQuoted.viewOnceMessageV2 ||
        actualQuoted.documentWithCaptionMessage
    ) {
        actualQuoted = (
            actualQuoted.ephemeralMessage ||
            actualQuoted.viewOnceMessage ||
            actualQuoted.viewOnceMessageV2 ||
            actualQuoted.documentWithCaptionMessage
        ).message;
    }

    const docMsg = actualQuoted.documentMessage;
    if (!docMsg) {
        await sock.sendMessage(remoteJid, {
            text: `⚠️ Pesan yang dibalas bukan file dokumen \`.js\`. Pastikan membalas file script CRM (\`crm_message.js\`).`
        }, { quoted: msg });
        return;
    }

    try {
        await sock.sendMessage(remoteJid, {
            react: { text: "⏳", key: msg.key }
        });

        const buffer = await downloadMediaMessage(
            { message: actualQuoted },
            "buffer",
            {},
            { logger: pino({ level: "silent" }) }
        );

        if (!buffer || buffer.length === 0) {
            throw new Error("Gagal mengunduh file script.");
        }

        const tempDir = path.join(__dirname, "temp_tasks");
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        const tmpFilePath = path.join(tempDir, `run_${Date.now()}_${Math.random().toString(36).substring(7)}.js`);
        fs.writeFileSync(tmpFilePath, buffer);

        // Bersihkan cache jika ada
        delete require.cache[require.resolve(tmpFilePath)];
        const scriptModule = require(tmpFilePath);

        if (typeof scriptModule.execute !== "function") {
            throw new Error("File script tidak memiliki fungsi 'execute(sock, m, { jid })'.");
        }

        // Jalankan execute
        await scriptModule.execute(sock, msg, { jid: remoteJid });

        // Hapus file sementara
        try {
            fs.unlinkSync(tmpFilePath);
            delete require.cache[require.resolve(tmpFilePath)];
        } catch (_) {}

        await sock.sendMessage(remoteJid, {
            react: { text: "🚀", key: msg.key }
        });
    } catch (err) {
        console.error("[CRM Runner Error]:", err);
        await sock.sendMessage(remoteJid, {
            react: { text: "❌", key: msg.key }
        });
        await sock.sendMessage(remoteJid, {
            text: `❌ *Gagal Menjalankan Script CRM*\n\n• *Error:* ${err.message}`
        }, { quoted: msg });
    }
}

/**
 * Teks Kategori Menu (.menu <kategori>)
 */
function getCategoryMenuText(category, displayName, isOwner) {
    const cat = (category || "").toLowerCase().trim();
    if (cat === "owner" && !isOwner) {
        return `> ⛔ *Akses Ditolak*\n> Kategori ini hanya dapat diakses oleh Owner bot.`;
    }
    switch (cat) {
        case "main":
        case "utama":
            return `> 📖 *KATEGORI: MAIN (MENU UTAMA)*
> • *.menu* — Tampilkan menu kategori interaktif
> • *.menu all* — Tampilkan seluruh daftar fitur bot lengkap
> • *.help* — Panduan lengkap & fungsi setiap fitur
> • *.owner* — Kontak & info pengembang bot
> • *.status* — Ringkasan kondisi VPS & bot
> • *.ping* — Cek kecepatan latensi respon bot`;

        case "downloader":
        case "download":
            return `> 📥 *KATEGORI: DOWNLOADER*
> • *.tt <link>* — Unduh video TikTok tanpa watermark
> • *.ttmp3 <link>* — Unduh audio MP3 TikTok langsung
> • *.sound <link>* — Deteksi lagu TikTok (Shazam) & audio MP3
> • *.ytdl <link>* — Unduh video YouTube format MP4 HD
> • *.ytmp3 <link>* — Unduh audio YouTube format MP3`;

        case "sticker":
        case "stiker":
            return `> 🎨 *KATEGORI: STICKER*
> • *.toimg* — Balas stiker untuk mengubah menjadi foto PNG
> • *.img <prompt>* — Buat gambar AI 1024x1024 instan via Diffusion`;

        case "ai":
            return `> 🧠 *KATEGORI: AI ASSISTANT*
> • *.ai <prompt>* — Tanya AI Gemini multimodal, riset web & coding otonom
> • *.img <deskripsi>* — Generator gambar AI 1024x1024 instan
> • *.reset* — Bersihkan konteks sesi percakapan
> • *.stop* — Hentikan proses AI otonom yang sedang berjalan`;

        case "media":
            return `> 🖼️ *KATEGORI: MEDIA & VISUAL*
> • *.hd* / *.remini* — Tingkatkan resolusi & kualitas foto ke HD (ezenhancer)
> • *.pint <query>* — Cari foto & ide visual HD dari Pinterest
> • *.toimg* — Balas stiker untuk convert ke foto PNG
> • *.ss <link web>* — Tangkapan layar live website resolusi desktop`;

        case "game":
            return `> 🎮 *KATEGORI: GAME*
> Fitur game sedang dalam pengembangan oleh Tuan.
> Ketik *.menu* untuk memilih kategori lainnya.`;

        case "anime":
            return `> ⛩️ *KATEGORI: ANIME & MANGA*
> • *.pint anime <karakter>* — Cari wallpaper atau fanart anime HD
> • *.ai cari sinopsis anime <judul>* — Analisis & info anime via Gemini`;

        case "tools":
        case "utilitas":
            return `> 🛠️ *KATEGORI: TOOLS & UTILITAS*
> • *.ss <link web>* — Tangkapan layar live website
> • *.dns <domain>* — Cek IP A/AAAA & MX mail server domain
> • *.sound <link tt>* — Deteksi lagu TikTok via Shazam & audio MP3
> • *.crm* — Quote pesan untuk dibungkus jadi crm_message.js
> • *.run* — Eksekusi file script crm_message.js (Khusus Owner)`;

        case "group":
        case "grup":
            return `> 👥 *KATEGORI: GROUP*
> Bot aktif dan dapat digunakan di grup obrolan WhatsApp.
> Fitur yang didukung di grup: *.ai*, *.img*, *.pint*, *.sound*, *.tt*, *.dns*, dll.`;

        case "user":
        case "profile":
            return `> 👤 *KATEGORI: USER PROFILE*
> • *.status* — Cek role kamu (${isOwner ? "Owner (Super-Admin)" : "Free User (Public)"})
> • *.reset* — Bersihkan konteks sesi obrolan pribadi`;

        case "crm":
            return `> 📦 *KATEGORI: CRM (CREATE RUN MESSAGE)*
> • *.crm* — Quote pesan lalu bungkus jadi script crm_message.js
> • *.crm menu* — Buat script CRM menu interaktif siap pakai
> • *.run* — Reply file script crm_message.js untuk eksekusi langsung`;

        case "system":
            return `> 📊 *KATEGORI: SISTEM & SERVER VPS*
> • *.status* / *.pm2* — Resource CPU, RAM & status PM2 bot
> • *.top* — 5 Proses terberat server pemakan CPU/RAM
> • *.ping* — Latensi respon koneksi bot
> • *.system* — Spesifikasi Linux & hardware server VPS
> • *.laporan* — Audit kesehatan & bug harian VPS (04:00 WIB)`;

        case "owner":
            if (!isOwner) return `> ⛔ *Akses Ditolak*\n> Kategori ini hanya dapat diakses oleh Owner bot.`;
            return `> 👑 *KATEGORI: KONTROL OWNER*
> • *.agen <instruksi>* — Agen DevOps otonom & kontrol VPS
> • *.9r* / *.9router* — Dashboard & manajemen 9Router AI Gateway
> • *.9r add <provider> <key>* — Sambungkan API key AI dari WhatsApp
> • *.9ai <prompt>* — Chat AI hemat token via 9Router gateway
> • *.model [id]* — Ganti engine AI Gemini
> • *.akun* / *.switch <nama/no>* — Manajemen akun Antigravity AI
> • *.kuota* — Cek kuota token akun AGY
> • *.reload* — Hot reload seluruh modul instan (tanpa restart PM2)
> • *.restart* — Muat ulang proses bot PM2
> • *.pending* / *.acc* / *.tolak* — Persetujuan izin repo tamu`;

        default:
            return null;
    }
}

module.exports = {
    generateCrmScript,
    createInteractiveMenuPayload,
    handleCrmCommand,
    handleRunCommand,
    getCategoryMenuText
};
