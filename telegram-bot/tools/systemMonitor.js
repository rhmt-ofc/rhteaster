const { execSync } = require("child_process");
const os = require("os");
const fs = require("fs");
const path = require("path");

function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function getSystemStatus() {
    try {
        const uptimeSeconds = os.uptime();
        const days = Math.floor(uptimeSeconds / (3600 * 24));
        const hours = Math.floor((uptimeSeconds % (3600 * 24)) / 3600);
        const minutes = Math.floor((uptimeSeconds % 3600) / 60);
        const uptimeStr = `${days}h ${hours}j ${minutes}m`;

        const totalMem = Math.round(os.totalmem() / (1024 * 1024));
        const freeMem = Math.round(os.freemem() / (1024 * 1024));
        const usedMem = totalMem - freeMem;
        const memPercent = ((usedMem / totalMem) * 100).toFixed(1);

        let diskInfo = "N/A";
        try {
            const dfOut = execSync("df -h / | awk 'NR==2 {print $3\"/\"$2\" (\"$5\")\"}'", { encoding: "utf8" }).trim();
            if (dfOut) diskInfo = dfOut;
        } catch (_) {}

        let pm2Summary = "Tidak ada proses aktif";
        try {
            const pm2Raw = execSync("pm2 jlist 2>/dev/null", { encoding: "utf8" });
            const list = JSON.parse(pm2Raw);
            if (list && list.length > 0) {
                pm2Summary = list.map(p => {
                    const status = p.pm2_env?.status === "online" ? "[online]" : `[${p.pm2_env?.status || "offline"}]`;
                    const ram = (p.monit?.memory / 1024 / 1024).toFixed(1);
                    return `• <b>${escapeHtml(p.name)}</b> [ID: ${p.pm_id}]: <code>${status}</code> (RAM: ${ram}MB)`;
                }).join("\n");
            }
        } catch (_) {}

        return (
            `<b>STATUS SISTEM VPS</b>\n\n` +
            `<blockquote>` +
            `Uptime : <code>${uptimeStr}</code>\n` +
            `RAM    : <code>${usedMem}MB / ${totalMem}MB (${memPercent}%)</code>\n` +
            `Disk   : <code>${escapeHtml(diskInfo)}</code>\n` +
            `CPU    : <code>${os.cpus().length} core (${os.arch()})</code>` +
            `</blockquote>\n\n` +
            `<b>Layanan PM2:</b>\n${pm2Summary}`
        );
    } catch (e) {
        return `Gagal membaca status sistem: ${escapeHtml(e.message)}`;
    }
}

function getPm2List() {
    try {
        const pm2Raw = execSync("pm2 jlist 2>/dev/null", { encoding: "utf8" });
        const list = JSON.parse(pm2Raw);
        if (!list || list.length === 0) return "Tidak ada proses PM2 yang terdaftar.";

        const lines = list.map(p => {
            const status = p.pm2_env?.status || "unknown";
            const mem = (p.monit?.memory / 1024 / 1024).toFixed(1);
            const cpu = p.monit?.cpu || 0;
            const restarts = p.pm2_env?.restart_time || 0;
            const uptimeSec = p.pm2_env?.pm_uptime ? Math.floor((Date.now() - p.pm2_env.pm_uptime) / 1000) : 0;
            const uptimeMin = Math.floor(uptimeSec / 60);

            return (
                `<b>#${p.pm_id} ${escapeHtml(p.name)}</b> <code>[${status}]</code>\n` +
                `<blockquote>RAM: ${mem}MB | CPU: ${cpu}% | Restarts: ${restarts}x | Uptime: ${uptimeMin}m</blockquote>`
            );
        });

        return `<b>DAFTAR PROSES PM2</b>\n\n${lines.join("\n\n")}`;
    } catch (e) {
        return `Gagal membaca PM2: ${escapeHtml(e.message)}`;
    }
}

function getRepoList() {
    const repos = [
        { name: "My-portofolio", path: "/home/rdev/My-portofolio" },
        { name: "wa-agent-bot", path: "/home/rdev/wa-agent-bot" },
        { name: "tg-agent-bot", path: "/home/rdev/tg-agent-bot" },
        { name: "Auto-repo", path: "/home/rdev/Auto-repo" },
        { name: "remotion-template", path: "/home/rdev/remotion-template" }
    ];

    const results = repos.map(r => {
        if (!fs.existsSync(r.path)) {
            return `• <b>${escapeHtml(r.name)}</b>: <i>Tidak ditemukan</i>`;
        }

        const isGit = fs.existsSync(path.join(r.path, ".git"));
        if (!isGit) {
            return `• <b>${escapeHtml(r.name)}</b>: Direktori lokal`;
        }

        try {
            const branch = execSync(`git -C "${r.path}" rev-parse --abbrev-ref HEAD 2>/dev/null`, { encoding: "utf8" }).trim() || "unknown";
            const lastCommit = execSync(`git -C "${r.path}" log -1 --format="%s" 2>/dev/null`, { encoding: "utf8" }).trim() || "-";
            const shortCommit = lastCommit.length > 35 ? lastCommit.substring(0, 32) + "..." : lastCommit;
            return `• <b>${escapeHtml(r.name)}</b> [<code>${escapeHtml(branch)}</code>]\n  <blockquote>${escapeHtml(shortCommit)}</blockquote>`;
        } catch (_) {
            return `• <b>${escapeHtml(r.name)}</b>: [Git]`;
        }
    });

    return `<b>REPOSITORI & FOLDER VPS</b>\n\n${results.join("\n\n")}`;
}

function cleanSystemCache() {
    try {
        const memBefore = Math.round(os.freemem() / (1024 * 1024));
        try {
            execSync("sudo sync && sudo sysctl -w vm.drop_caches=3 2>/dev/null", { encoding: "utf8" });
        } catch (_) {
            execSync("sync", { encoding: "utf8" });
        }
        const memAfter = Math.round(os.freemem() / (1024 * 1024));
        const diff = memAfter - memBefore;

        return (
            `<b>PEMBERSIHAN CACHE RAM</b>\n\n` +
            `<blockquote>` +
            `RAM Bebas Sebelum : <code>${memBefore} MB</code>\n` +
            `RAM Bebas Sekarang : <code>${memAfter} MB</code>\n` +
            `Estimasi Dilepas   : <code>+${diff > 0 ? diff : 0} MB</code>` +
            `</blockquote>`
        );
    } catch (e) {
        return `Gagal membersihkan cache: ${escapeHtml(e.message)}`;
    }
}

module.exports = { getSystemStatus, getPm2List, getRepoList, cleanSystemCache, escapeHtml };
