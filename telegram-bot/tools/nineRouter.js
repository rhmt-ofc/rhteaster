/**
 * nineRouter.js - Integrasi kontrol dan query 9Router untuk tg-agent-bot
 */
const http = require("http");
const config = require("../config");
const { escapeHtml } = require("./telegramFormatter");

function makeRequest(method, path, body = null) {
    return new Promise((resolve, reject) => {
        const url = new URL(path, config.nineRouterBase);
        const req = http.request(url, {
            method,
            headers: {
                "Authorization": `Bearer ${config.nineRouterApiKey}`,
                "Content-Type": "application/json"
            },
            timeout: 10000
        }, (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", () => {
                try {
                    const parsed = JSON.parse(data);
                    resolve({ status: res.statusCode, data: parsed });
                } catch (_) {
                    resolve({ status: res.statusCode, raw: data });
                }
            });
        });

        req.on("error", reject);
        req.on("timeout", () => {
            req.destroy();
            reject(new Error("9Router connection timeout"));
        });

        if (body) {
            req.write(JSON.stringify(body));
        }
        req.end();
    });
}

async function handleNineRouterCommand(ctx, subCommand = "") {
    const clean = subCommand.trim();

    if (!clean || clean === "status") {
        try {
            const res = await makeRequest("GET", "/health");
            return ctx.reply(
                `<b>9ROUTER GATEWAY STATUS</b>\n\n` +
                `<blockquote>` +
                `Endpoint : <code>${escapeHtml(config.nineRouterBase)}</code>\n` +
                `Status   : <code>${res.status === 200 ? "Online [OK]" : "Warning"}</code>\n` +
                `Respon   : <code>${escapeHtml(JSON.stringify(res.data || res.raw))}</code>` +
                `</blockquote>\n\n` +
                `Gunakan:\n` +
                `• <code>.9r models</code> : Daftar model tersambung\n` +
                `• <code>.9ai &lt;prompt&gt;</code> : Query cepat via gateway 9Router`,
                { parse_mode: "HTML", reply_to_message_id: ctx.message?.message_id }
            );
        } catch (err) {
            return ctx.reply(`Gagal menghubungi 9Router lokal: ${escapeHtml(err.message)}`, {
                reply_to_message_id: ctx.message?.message_id
            });
        }
    }

    if (clean === "models" || clean === "list") {
        try {
            const res = await makeRequest("GET", "/v1/models");
            const models = res.data?.data || [];
            if (models.length === 0) {
                return ctx.reply("Belum ada model aktif di 9Router.", { reply_to_message_id: ctx.message?.message_id });
            }
            const listText = models.slice(0, 15).map(m => `• <code>${escapeHtml(m.id)}</code>`).join("\n");
            return ctx.reply(`<b>Daftar Model 9Router:</b>\n\n${listText}`, {
                parse_mode: "HTML",
                reply_to_message_id: ctx.message?.message_id
            });
        } catch (err) {
            return ctx.reply(`Gagal membaca model 9Router: ${escapeHtml(err.message)}`, {
                reply_to_message_id: ctx.message?.message_id
            });
        }
    }

    return ctx.reply("Perintah 9Router tidak dikenali. Coba: <code>.9r status</code> atau <code>.9r models</code>", {
        parse_mode: "HTML",
        reply_to_message_id: ctx.message?.message_id
    });
}

module.exports = {
    handleNineRouterCommand
};
