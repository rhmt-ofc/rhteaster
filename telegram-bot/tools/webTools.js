/**
 * webTools.js - Web screenshot, DNS check, Ping, etc. untuk tg-agent-bot
 */
const { exec } = require("child_process");
const dns = require("dns").promises;
const fs = require("fs");
const path = require("path");
const { escapeHtml } = require("./telegramFormatter");

/**
 * Handle DNS Lookup
 */
async function handleDns(ctx, domain) {
    if (!domain) {
        return ctx.reply("Gunakan format: <code>.dns &lt;domain&gt;</code>\nContoh: <code>.dns rhmt.biz.id</code>", { parse_mode: "HTML" });
    }

    const cleanDomain = domain.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    try {
        const [aRecords, mxRecords] = await Promise.allSettled([
            dns.resolve4(cleanDomain),
            dns.resolveMx(cleanDomain)
        ]);

        let res = `<b>DNS RECORD: ${escapeHtml(cleanDomain)}</b>\n\n`;

        if (aRecords.status === "fulfilled" && aRecords.value.length > 0) {
            res += `<b>A Record (IPv4):</b>\n` + aRecords.value.map(ip => `• <code>${escapeHtml(ip)}</code>`).join("\n") + "\n\n";
        } else {
            res += `<b>A Record:</b> Tidak ditemukan\n\n`;
        }

        if (mxRecords.status === "fulfilled" && mxRecords.value.length > 0) {
            res += `<b>MX Record (Mail):</b>\n` + mxRecords.value.map(mx => `• <code>${escapeHtml(mx.exchange)}</code> (Pri: ${mx.priority})`).join("\n");
        }

        return ctx.reply(res, { parse_mode: "HTML", reply_to_message_id: ctx.message?.message_id });
    } catch (err) {
        return ctx.reply(`Gagal lookup DNS untuk <code>${escapeHtml(cleanDomain)}</code>: ${escapeHtml(err.message)}`, {
            parse_mode: "HTML",
            reply_to_message_id: ctx.message?.message_id
        });
    }
}

/**
 * Handle Ping VPS
 */
function handlePing(ctx) {
    const start = Date.now();
    ctx.reply("Mengukur latensi...", { reply_to_message_id: ctx.message?.message_id }).then((sentMsg) => {
        const latency = Date.now() - start;
        ctx.telegram.editMessageText(
            ctx.chat.id,
            sentMsg.message_id,
            undefined,
            `<b>PONG!</b>\nLatensi Telegram API: <code>${latency} ms</code>`,
            { parse_mode: "HTML" }
        ).catch(() => {});
    }).catch(() => {});
}

module.exports = {
    handleDns,
    handlePing
};
