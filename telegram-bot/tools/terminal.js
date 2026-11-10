const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");
const config = require("../config");
const { escapeHtml } = require("./systemMonitor");

function executeShell(command, ctx, onDone) {
    const isRestartingSelf = /(?:pm2\s+(?:restart|reload)\s+(?:tg-bot|all)|reboot)/i.test(command);

    if (isRestartingSelf) {
        if (typeof onDone === "function") onDone();
        ctx.reply(`<b>[TERMINAL SHELL]</b>\n$ <code>${escapeHtml(command)}</code>\n\nMemulai restart bot...`, {
            parse_mode: "HTML"
        });
        setTimeout(() => {
            try { exec(command); } catch (e) { console.error("[TG RESTART ERR]", e); }
        }, 1500);
        return;
    }

    const execOptions = {
        cwd: config.defaultCwd,
        timeout: 60000,
        maxBuffer: 10 * 1024 * 1024,
        shell: "/bin/bash",
        env: {
            ...process.env,
            PATH: `/home/rdev/.local/bin:/home/rdev/.bun/bin:${process.env.PATH}`
        }
    };

    exec(command, execOptions, async (error, stdout, stderr) => {
        if (typeof onDone === "function") onDone();

        const outStr = (stdout || "").trim();
        const errStr = (stderr || "").trim();

        let combined = "";
        if (outStr) combined += outStr;
        if (errStr) combined += (combined ? "\n\n[STDERR]:\n" : "") + errStr;

        if (!combined && !error) {
            combined = "(Perintah selesai tanpa keluaran output / exit code 0)";
        } else if (error && !combined) {
            combined = `Error (${error.code || "FAILED"}): ${error.message}`;
        }

        // Jika output melebihi batas pesan Telegram (3500 karakter)
        if (combined.length > 3500) {
            const remainingLines = combined.split("\n").length;
            const caption = `<b>$ ${escapeHtml(command)}</b>\n\n<i>Output panjang (${combined.length} karakter / ${remainingLines} baris). Berkas terlampir.</i>`;

            const tempFile = path.join("/tmp", `tg_term_${Date.now()}.txt`);
            try {
                fs.writeFileSync(tempFile, `COMMAND: $ ${command}\nWAKTU: ${new Date().toISOString()}\n\n=== OUTPUT LENGKAP ===\n\n${combined}`);
                await ctx.replyWithDocument({ source: tempFile, filename: "terminal_output.txt" }, {
                    caption: caption,
                    parse_mode: "HTML"
                });
                try { fs.unlinkSync(tempFile); } catch (_) {}
            } catch (docErr) {
                const chunk = combined.substring(0, 3200);
                await ctx.reply(`<b>$ ${escapeHtml(command)}</b>\n\n<pre><code class="language-bash">${escapeHtml(chunk)}\n... [Dipotong]</code></pre>`, {
                    parse_mode: "HTML"
                });
            }
        } else {
            const responseHtml = `<b>$ ${escapeHtml(command)}</b>\n\n<pre><code class="language-bash">${escapeHtml(combined)}</code></pre>`;
            await ctx.reply(responseHtml, { parse_mode: "HTML" }).catch(async () => {
                await ctx.reply(`$ ${command}\n\n${combined}`);
            });
        }
    });
}

module.exports = { executeShell };
