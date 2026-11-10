/**
 * Helper Pesan Interaktif WhatsApp (Baileys Native Flow & Interactive Message)
 * Mendukung Single Select List Menu dengan Kategori Native WhatsApp.
 */

const { proto, generateWAMessageFromContent } = require("@whiskeysockets/baileys");
const { execSync } = require("child_process");
const crypto = require("crypto");
const os = require("os");
const config = require("./config");

/**
 * Format detik menjadi durasi ringkas (contoh: 1h 28m 37s atau 2d 15h 24m 11s)
 */
function formatUptime(seconds) {
    const sec = Math.floor(Number(seconds) || 0);
    const d = Math.floor(sec / (3600 * 24));
    const h = Math.floor((sec % (3600 * 24)) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);

    const parts = [];
    if (d > 0) parts.push(`${d}d`);
    if (h > 0 || d > 0) parts.push(`${h}h`);
    if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`);
    parts.push(`${s}s`);
    return parts.join(" ");
}

/**
 * Mengirim Pesan Interaktif Native Flow WhatsApp (List Menu & Buttons)
 * Dilengkapi messageSecret & additionalNodes binary biz WhatsApp modern
 */
async function sendInteractiveMessage(sock, jid, options, quotedMsg = null) {
    const {
        headerTitle = "",
        headerSubtitle = "",
        bodyText = "",
        footerText = `⚡ Powered by ${config.botName || "Antigravity Agent"} • rhmt.biz.id`,
        buttons = [],
        messageParamsJson = null,
        mentions = []
    } = options;

    const secret = crypto.randomBytes(32);

    const interactiveMessageObj = {
        body: proto.Message.InteractiveMessage.Body.create({
            text: bodyText
        }),
        footer: proto.Message.InteractiveMessage.Footer.create({
            text: footerText
        }),
        header: proto.Message.InteractiveMessage.Header.create({
            title: headerTitle || undefined,
            subtitle: headerSubtitle || undefined,
            hasMediaAttachment: false
        }),
        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: buttons,
            messageParamsJson: messageParamsJson || undefined
        }),
        contextInfo: {
            mentionedJid: mentions && mentions.length ? mentions : undefined
        }
    };

    const finalMessage = {
        messageContextInfo: {
            deviceListMetadata: {},
            deviceListMetadataVersion: 2,
            messageSecret: secret
        },
        viewOnceMessage: {
            message: {
                messageContextInfo: {
                    deviceListMetadata: {},
                    deviceListMetadataVersion: 2,
                    messageSecret: secret
                },
                interactiveMessage: proto.Message.InteractiveMessage.create(interactiveMessageObj)
            }
        }
    };

    const firstBtnName = buttons[0]?.name || "mixed";
    const hasMixedBtns = buttons.some(b => b.name !== firstBtnName);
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
                        v: "1"
                    },
                    content: [
                        {
                            tag: "native_flow",
                            attrs: {
                                v: "9",
                                name: flowName
                            }
                        }
                    ]
                }
            ]
        }
    ];

    const isGroup = jid && jid.endsWith("@g.us");
    if (!isGroup) {
        additionalNodes.push({ tag: "bot", attrs: { biz_bot: "1" } });
    }

    const msg = generateWAMessageFromContent(jid, finalMessage, {
        userJid: sock.user?.id || undefined,
        quoted: quotedMsg || undefined
    });

    await sock.relayMessage(jid, msg.message, {
        messageId: msg.key.id,
        additionalNodes: additionalNodes
    });

    return msg;
}

/**
 * Menu Interaktif Native Flow dengan Kategori Bawaan WhatsApp (single_select)
 * @param {boolean} showDescription - Jika false, menu akan tampil bersih dan ringkas tanpa penjelasan di setiap item.
 */
async function sendInteractiveMenu(sock, jid, displayName, isOwner, quotedMsg, fallbackFn = null, showDescription = false) {
    let uptimeStr = "Unknown";
    try {
        uptimeStr = execSync("uptime -p").toString().replace(/^up\s+/i, "").trim();
    } catch (_) {}

    const sections = [
        {
            title: "🧠 ASISTEN AI & KREATIF",
            highlight_label: "Populer",
            rows: [
                {
                    header: "Multimodal",
                    title: "Tanya AI (.ai)",
                    description: "Chatbot cerdas serbaguna & analisis data",
                    id: ".ai halo apa kabar?"
                },
                {
                    header: "Diffusion AI",
                    title: "Bikin Gambar AI (.img)",
                    description: "Generator gambar instan resolusi tinggi",
                    id: ".img anime aesthetic cyber city"
                },
                {
                    header: "Visual Feed",
                    title: "Pinterest HD (.pint)",
                    description: "Cari foto dan ilustrasi HD interaktif",
                    id: ".pint cyberpunk aesthetic"
                },
                {
                    header: "TikTok",
                    title: "Download TikTok (.tt)",
                    description: "Unduh video TikTok tanpa watermark",
                    id: ".tt"
                },
                {
                    header: "Panduan",
                    title: "Panduan Fitur (.help)",
                    description: "Penjelasan lengkap fungsi & cara penggunaan",
                    id: ".help"
                },
                {
                    header: "Session",
                    title: "Reset Percakapan (.reset)",
                    description: "Bersihkan konteks riwayat percakapan",
                    id: ".reset"
                }
            ]
        },
        {
            title: "📦 CRM & MESSAGE RUNNER",
            highlight_label: "Baru",
            rows: [
                {
                    header: "Ekstraktor Pesan",
                    title: "Create Run Message (.crm)",
                    description: "Quote pesan lalu bungkus jadi script crm_message.js",
                    id: ".crm"
                },
                {
                    header: "Runner Script",
                    title: "Jalankan Script CRM (.run)",
                    description: "Reply file script crm_message.js lalu jalankan ke chat",
                    id: ".run"
                }
            ]
        },
        {
            title: "🛠️ NATIVE TOOLS (0 TOKEN)",
            rows: [
                {
                    header: "Audio Shazam",
                    title: "Lagu TikTok (.sound)",
                    description: "Deteksi judul lagu via Shazam & kirim MP3",
                    id: ".sound"
                },
                {
                    header: "Audio TikTok",
                    title: "TikTok MP3 (.ttmp3)",
                    description: "Unduh audio langsung dari TikTok",
                    id: ".ttmp3"
                },
                {
                    header: "Video YouTube",
                    title: "Download Video (.ytdl)",
                    description: "Unduh video YouTube format MP4 HD",
                    id: ".ytdl"
                },
                {
                    header: "Audio YouTube",
                    title: "Download Lagu (.ytmp3)",
                    description: "Unduh audio lagu YouTube berkualitas jernih",
                    id: ".ytmp3"
                },
                {
                    header: "Stiker Tools",
                    title: "Stiker ke Foto (.toimg)",
                    description: "Konversi stiker WA menjadi foto format PNG",
                    id: ".toimg"
                },
                {
                    header: "Clear Status WA",
                    title: "HD Status WA (.hdstatus)",
                    description: "Optimasi video/foto status jernih anti-buram hingga 90s",
                    id: ".hdstatus"
                },
                {
                    header: "Playwright",
                    title: "Screenshot Web (.ss)",
                    description: "Tangkapan layar live website resolusi desktop",
                    id: ".ss https://rhmt.biz.id"
                },
                {
                    header: "Network",
                    title: "Cek DNS / IP (.dns)",
                    description: "Resolusi IP A/AAAA dan Mail Server MX",
                    id: ".dns rhmt.biz.id"
                }
            ]
        },
        {
            title: "📊 SISTEM & SERVER VPS",
            rows: [
                {
                    header: "Laporan Harian",
                    title: "Laporan VPS (.laporan)",
                    description: "Cek kesehatan VPS & audit bug lengkap",
                    id: ".laporan"
                },
                {
                    header: "Resource",
                    title: "Status Server (.status)",
                    description: "Cek RAM, CPU, Uptime VPS & PM2 Bot",
                    id: ".status"
                },
                {
                    header: "Load Server",
                    title: "Top Proses (.top)",
                    description: "5 Proses terberat pemakan CPU/RAM saat ini",
                    id: ".top"
                },
                {
                    header: "Latensi",
                    title: "Ping Respon (.ping)",
                    description: "Cek kecepatan respon bot WhatsApp ke server",
                    id: ".ping"
                },
                {
                    header: "Hardware",
                    title: "Spesifikasi (.system)",
                    description: "Info OS distro Linux, CPU & kernel",
                    id: ".system"
                }
            ]
        },
        {
            title: "🌐 TAUTAN RESMI TUAN",
            rows: [
                {
                    header: "Website",
                    title: "Portofolio Tuan (.porto)",
                    description: "Kunjungi web portofolio di https://rhmt.biz.id",
                    id: ".porto"
                },
                {
                    header: "Platform Belajar",
                    title: "Latihan TKA SMA (.tka)",
                    description: "Simulasi CBT daring dan modul materi lengkap",
                    id: ".tka"
                },
                {
                    header: "Repositori",
                    title: "GitHub Tuan (.sc)",
                    description: "Kunjungi profil GitHub di https://github.com/rhmt-ofc",
                    id: ".sc"
                }
            ]
        }
    ];

    if (isOwner) {
        sections.push({
            title: "👑 KONTROL KHUSUS OWNER",
            rows: [
                {
                    header: "Super-Admin",
                    title: "AI Otonom (.agen)",
                    description: "Kontrol VPS, edit file & coding otonom",
                    id: ".agen status server"
                },
                {
                    header: "Process",
                    title: "Restart Bot (.restart)",
                    description: "Muat ulang process wa-bot di PM2 instan",
                    id: ".restart"
                },
                {
                    header: "Engine AI",
                    title: "Pilih Model (.model)",
                    description: "Ganti engine model AI yang aktif",
                    id: ".model"
                },
                {
                    header: "Multi-Akun",
                    title: "Kelola Akun (.akun)",
                    description: "Manajemen switch akun Antigravity",
                    id: ".akun"
                },
                {
                    header: "Status Kuota",
                    title: "Kuota & Token (.kuota)",
                    description: "Cek kuota 5-hour & weekly model AGY",
                    id: ".kuota"
                },
                {
                    header: "Keamanan",
                    title: "Pending (.pending)",
                    description: "Cek permohonan modifikasi repo dari tamu",
                    id: ".pending"
                },
                {
                    header: "Clear Status WA",
                    title: "HD Status WA (.hdstatus)",
                    description: "Optimasi video/foto status jernih anti-buram hingga 90s",
                    id: ".hdstatus"
                }
            ]
        });
    }

    // Format sections: bersihkan deskripsi jika showDescription = false agar menu ringkas & rapi
    const formattedSections = sections.map(sec => ({
        title: sec.title,
        ...(sec.highlight_label ? { highlight_label: sec.highlight_label } : {}),
        rows: sec.rows.map(row => {
            const item = {
                title: row.title,
                id: row.id
            };
            if (showDescription) {
                if (row.description) item.description = row.description;
                if (row.header) item.header = row.header;
            }
            return item;
        })
    }));

    const bodyText =
`*MENU UTAMA BOT WHATSAPP*
• *Pengguna:* ${displayName}
• *Akses:* ${isOwner ? "Owner (Super-Admin)" : "Guest (Public)"}
• *Uptime:* ${uptimeStr}
• *Prefix:* . (Titik)

Silakan ketuk tombol *Pilih Menu* di bawah untuk memilih fitur.
_Ketik *.help* untuk melihat penjelasan lengkap setiap fitur._`;

    // WhatsApp Native Flow: single_select HARUS menjadi satu-satunya tombol di dalam array
    const buttons = [
        {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
                title: "📋 Pilih Menu",
                sections: formattedSections
            })
        }
    ];

    try {
        await sendInteractiveMessage(sock, jid, {
            headerTitle: "🤖 DAFTAR MENU UTAMA",
            headerSubtitle: "WhatsApp AI Assistant",
            bodyText: bodyText,
            footerText: "⚡ Powered by Antigravity Agent • rhmt.biz.id",
            buttons: buttons
        }, quotedMsg);
        return true;
    } catch (err) {
        console.error("[sendInteractiveMenu] Relay error, fallback:", err.message);
        if (typeof fallbackFn === "function") {
            const fallbackText = fallbackFn(displayName, isOwner);
            await sock.sendMessage(jid, { text: fallbackText }, { quoted: quotedMsg });
        }
        return false;
    }
}

/**
 * Teks Menu Kategori Native WhatsApp
 */
function getNativeMenuOverviewText(userNumber = "user", isOwner = false) {
    const botUptime = formatUptime(process.uptime());
    const serverUptime = formatUptime(os.uptime());
    const statusText = isOwner ? "*ᴏᴡɴᴇʀ (sᴜᴘᴇʀ-ᴀᴅᴍɪɴ)*" : "*ɢᴜᴇsᴛ (ᴘᴜʙʟɪᴄ)*";
    const botName = config.botName || "Antigravity Agent";
    const greeting = isOwner ? `👑 ʜᴀɪ ᴛᴜᴀɴ @${userNumber}, ᴡᴇʟᴄᴏᴍᴇ ᴛᴏ *${botName}*` : `👋 ʜᴀɪ @${userNumber}, ᴡᴇʟᴄᴏᴍᴇ ᴛᴏ *${botName}*`;

    return `> ${greeting}

> ◦❒ sᴛᴀᴛᴜs       : ${statusText}
> ◦❒ ᴜᴘᴛɪᴍᴇ       : ${botUptime}
> ◦❒ sᴇʀᴠᴇʀ ᴜᴘᴛɪᴍᴇ : ${serverUptime}
> ◦❒ ᴍᴏᴅᴇ         : ${isOwner ? "ᴘʀɪᴠᴀᴛᴇ (ᴏᴡɴᴇʀ)" : "ᴘᴜʙʟɪᴄ"}
> ◦❒ ᴘʀᴇғɪx       : *.* (dot)

> ◦❒ *ᴋᴀᴛᴇɢᴏʀɪ*
> ◦❒ main
> ◦❒ downloader
> ◦❒ sticker
> ◦❒ ai
> ◦❒ media
> ◦❒ tools
> ◦❒ system
> ◦❒ user${isOwner ? "\n> ◦❒ owner" : ""}

> ᴘɪʟɪʜ ᴋᴀᴛᴇɢᴏʀɪ ᴅɪ ᴛᴏᴍʙᴏʟ ʙᴀᴡᴀʜ, ᴀᴛᴀᴜ ᴋᴇᴛɪᴋ:
> .menu <kategori>
> .menu all`;
}

/**
 * Format Menu Native Khusus Model Drawer Kategori
 */
async function sendNativeCategoryMenu(sock, jid, options = {}, quotedMsg = null) {
    const defaultBotName = config.botName || "Antigravity Agent";
    const {
        userNumber = "user",
        isOwner = false,
        buttonTitle = "📋 Pilih Menu",
        footerText = `⚡ Powered by ${defaultBotName} • rhmt.biz.id`
    } = options;

    const bodyText = getNativeMenuOverviewText(userNumber, isOwner);

    const sections = [
        {
            title: "Informasi & Navigasi",
            rows: [
                {
                    title: "Main Menu",
                    id: ".menu main",
                    description: "Panduan utama, status bot & info pengembang"
                },
                {
                    title: "Semua Fitur",
                    id: ".menu all",
                    description: "Tampilkan seluruh 70+ fitur bot lengkap"
                },
                {
                    title: "Status Sistem & VPS",
                    id: ".status",
                    description: "Cek beban CPU, RAM, Uptime & PM2 server"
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
                    title: "Downloader",
                    id: ".menu downloader",
                    description: "Download TikTok, TikTok MP3, YouTube MP4/MP3"
                },
                {
                    title: "Sticker Maker",
                    id: ".menu sticker",
                    description: "Konversi stiker ke PNG & generator gambar AI"
                },
                {
                    title: "Media & Visual",
                    id: ".menu media",
                    description: "Pinterest HD, screenshot website & stiker"
                },
                {
                    title: "Tools & Utilitas",
                    id: ".menu tools",
                    description: "Live screenshot web, cek DNS/MX, CRM message"
                },
                {
                    title: "Sistem VPS",
                    id: ".menu system",
                    description: "Laporan harian VPS, top proses, ping bot"
                },
                {
                    title: "User Profile",
                    id: ".menu user",
                    description: "Cek role pengguna & reset sesi percakapan"
                }
            ]
        }
    ];

    if (isOwner) {
        sections[1].rows.push({
            title: "Owner & Super-Admin",
            id: ".menu owner",
            description: "Agen DevOps (.agen), switch akun AGY, ganti model"
        });
    }

    const buttons = [
        {
            name: "single_select",
            buttonParamsJson: JSON.stringify({
                title: buttonTitle,
                sections: sections
            })
        },
        {
            name: "cta_url",
            buttonParamsJson: JSON.stringify({
                display_text: "🌐 Portofolio Tuan",
                url: "https://rhmt.biz.id"
            })
        }
    ];

    const messageParamsJson = JSON.stringify({
        bottom_sheet: {
            in_thread_buttons_limit: 1,
            list_title: "bottom_sheet",
            button_title: defaultBotName
        }
    });

    const mentions = jid.endsWith("@s.whatsapp.net") ? [] : [`${userNumber}@s.whatsapp.net`];

    return await sendInteractiveMessage(sock, jid, {
        headerTitle: "",
        headerSubtitle: "",
        bodyText: bodyText,
        footerText: footerText,
        buttons: buttons,
        messageParamsJson: messageParamsJson,
        mentions: mentions
    }, quotedMsg);
}

module.exports = {
    formatUptime,
    sendInteractiveMessage,
    sendInteractiveMenu,
    sendNativeCategoryMenu,
    getNativeMenuOverviewText
};
