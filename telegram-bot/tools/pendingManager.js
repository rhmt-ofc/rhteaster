const fs = require("fs");
const path = require("path");
const { execSync, execFileSync } = require("child_process");
const config = require("../config");
const { escapeHtml } = require("./systemMonitor");

const DATA_DIR = path.join(__dirname, "../data");
const PENDING_STORE_PATH = path.join(DATA_DIR, "pending_projects.json");
const VPS2_HOST = config.vps2Host || "vps2";

const pendingSessions = new Map();

function ensureStoreDir() {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
}

function loadPendingStore() {
    try {
        if (!fs.existsSync(PENDING_STORE_PATH)) return {};
        const raw = fs.readFileSync(PENDING_STORE_PATH, "utf8");
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
        return {};
    }
}

function savePendingStore(store) {
    ensureStoreDir();
    fs.writeFileSync(PENDING_STORE_PATH, JSON.stringify(store, null, 2));
}

function safeExec(cmd, cwd) {
    try {
        return execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    } catch (_) {
        return "";
    }
}

/**
 * Klasifikasikan file yang berubah menjadi deskripsi area fungsional (bukan daftar path mentah)
 */
function summarizeChangedAreas(filePaths) {
    const areas = new Set();
    for (const fp of filePaths) {
        const lower = fp.toLowerCase();
        if (/\.(css|scss|tailwind|less)$/.test(lower)) {
            areas.add("tampilan & styling UI");
        } else if (/hook|use[A-Z]/.test(fp) || /\.(tsx|jsx)$/.test(lower)) {
            areas.add("komponen & logika antarmuka");
        } else if (/telegram-bot|tg-agent-bot|wa-agent-bot|bot|handler|helper|manager/.test(lower)) {
            areas.add("fitur & handler bot");
        } else if (/remotion|video|render|motion/.test(lower)) {
            areas.add("komponen animasi & render video");
        } else if (/config|package\.json|\.env|nginx|server\.js/.test(lower)) {
            areas.add("konfigurasi & layanan server");
        } else if (/\.md$|rules|gemini|claude|panduan|readme/.test(lower)) {
            areas.add("aturan & dokumentasi");
        } else if (/\.(png|jpg|jpeg|webp|svg|mp4|mp3|wav)$/.test(lower)) {
            areas.add("aset visual & media");
        } else if (/\.(json|ts|js|py|sh)$/.test(lower)) {
            areas.add("modul kode & skrip");
        }
    }
    return Array.from(areas);
}

/**
 * Bangun deskripsi perubahan yang substantif untuk satu repo lokal
 */
function buildLocalChangeDescription(repoPath, dirtyLines, unpushedMsgs, customNote) {
    const bullets = [];
    if (customNote) {
        bullets.push(customNote);
    }

    if (unpushedMsgs.length > 0) {
        const cleaned = unpushedMsgs.slice(0, 2).map((m) => m.trim());
        bullets.push(`Commit belum push (${unpushedMsgs.length}): ${cleaned.join("; ")}`);
    }

    if (dirtyLines.length > 0) {
        const files = dirtyLines.map((l) => {
            const rel = l.slice(3).trim().replace(/^"|"$/g, "");
            return rel.includes(" -> ") ? rel.split(" -> ").pop() : rel;
        });
        const areas = summarizeChangedAreas(files);
        const numstat = safeExec("git diff --numstat", repoPath);
        let added = 0;
        let deleted = 0;
        if (numstat) {
            for (const row of numstat.split("\n")) {
                const cols = row.trim().split(/\s+/);
                if (cols.length >= 2) {
                    added += Number(cols[0]) || 0;
                    deleted += Number(cols[1]) || 0;
                }
            }
        }
        const areaText = areas.length > 0 ? areas.join(", ") : "perubahan berkas lokal";
        const diffStats = (added > 0 || deleted > 0) ? `, +${added}/-${deleted} baris` : "";
        bullets.push(`Pembaruan pada ${areaText} (${dirtyLines.length} item${diffStats})`);
    }

    return bullets.join(" | ") || "Ada perubahan lokal belum disinkronkan ke remote.";
}

function getLatestRepoActivityMs(repoPath, porcelainLines) {
    let newest = 0;
    for (const line of porcelainLines.slice(0, 15)) {
        const rel = line.slice(3).trim().replace(/^"|"$/g, "");
        const target = rel.includes(" -> ") ? rel.split(" -> ").pop() : rel;
        try {
            const st = fs.statSync(path.join(repoPath, target));
            if (st.mtimeMs > newest) newest = st.mtimeMs;
        } catch (_) {}
    }
    if (!newest) {
        const ts = Number(safeExec("git log -1 --format=%ct", repoPath)) || 0;
        newest = ts * 1000;
    }
    return newest;
}

/**
 * Scan repositori git lokal di baseDir
 */
function scanLocalRepos(baseDir, hostLabel, store) {
    let entries = [];
    try {
        entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch (_) {
        return [];
    }

    const pending = [];
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const repoPath = path.join(baseDir, entry.name);
        if (!fs.existsSync(path.join(repoPath, ".git"))) continue;

        let statusRaw = "";
        try {
            statusRaw = execSync("git status --porcelain", {
                cwd: repoPath,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"]
            }).trimEnd();
        } catch (_) {}
        const dirtyLines = statusRaw ? statusRaw.split("\n").filter(Boolean) : [];
        const unpushedCount = Number(safeExec("git rev-list --count @{u}..HEAD", repoPath)) || 0;
        const storeKey = entry.name.toLowerCase();
        const customEntry = store[storeKey] || null;

        if (dirtyLines.length === 0 && unpushedCount === 0 && !customEntry) continue;

        const branch = safeExec("git rev-parse --abbrev-ref HEAD", repoPath) || "main";
        const unpushedMsgs = unpushedCount > 0
            ? safeExec("git log @{u}..HEAD --format=%s -n 3", repoPath).split("\n").filter(Boolean)
            : [];

        const description = buildLocalChangeDescription(
            repoPath,
            dirtyLines,
            unpushedMsgs,
            customEntry?.description || ""
        );

        pending.push({
            name: entry.name,
            path: repoPath,
            host: hostLabel,
            isRemoteVps2: false,
            branch,
            hasDirty: dirtyLines.length > 0,
            unpushedCount,
            customDescription: customEntry?.description || "",
            description,
            updatedAt: Math.max(
                getLatestRepoActivityMs(repoPath, dirtyLines),
                customEntry?.updatedAt || 0
            )
        });
    }
    return pending;
}

/**
 * Scan repositori git di VPS 2 Worker (/root) via SSH (jika bot sedang berjalan di VPS 1)
 */
function scanVps2Repos(store) {
    if (fs.existsSync("/root/.pm2") && process.env.HOME === "/root") {
        // Sedang berjalan langsung di VPS 2, sudah tercover oleh scanLocalRepos("/root")
        return [];
    }
    const pyScript = [
        "import os, subprocess, json",
        "res = []",
        "base = '/root'",
        "for name in os.listdir(base):",
        "    if name.startswith('.'): continue",
        "    p = os.path.join(base, name)",
        "    if not os.path.isdir(os.path.join(p, '.git')): continue",
        "    st = subprocess.run(['git', '-C', p, 'status', '--porcelain'], capture_output=True, text=True).stdout.splitlines()",
        "    up = subprocess.run(['git', '-C', p, 'rev-list', '--count', '@{u}..HEAD'], capture_output=True, text=True).stdout.strip()",
        "    upc = int(up) if up.isdigit() else 0",
        "    if not st and upc == 0: continue",
        "    br = subprocess.run(['git', '-C', p, 'rev-parse', '--abbrev-ref', 'HEAD'], capture_output=True, text=True).stdout.strip() or 'main'",
        "    msgs = subprocess.run(['git', '-C', p, 'log', '@{u}..HEAD', '--format=%s', '-n', '3'], capture_output=True, text=True).stdout.splitlines() if upc > 0 else []",
        "    ts_s = subprocess.run(['git', '-C', p, 'log', '-1', '--format=%ct'], capture_output=True, text=True).stdout.strip()",
        "    ts = (int(ts_s) * 1000) if ts_s.isdigit() else 0",
        "    files = [l[3:].strip().split(' -> ')[-1] for l in st]",
        "    res.append({'name': name, 'path': p, 'branch': br, 'dirtyFiles': files, 'unpushedCount': upc, 'unpushedMsgs': msgs, 'updatedAt': ts})",
        "print(json.dumps(res))"
    ].join("\n");

    try {
        const out = execFileSync("ssh", [
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=5",
            VPS2_HOST,
            "python3", "-"
        ], { input: pyScript, encoding: "utf8", timeout: 12000, stdio: ["pipe", "pipe", "pipe"] }).trim();

        if (!out) return [];
        const rows = JSON.parse(out);
        return rows.map((r) => {
            const customEntry = store[r.name.toLowerCase()] || null;
            const bullets = [];
            if (customEntry?.description) bullets.push(customEntry.description);
            if (r.unpushedMsgs && r.unpushedMsgs.length > 0) {
                bullets.push(`Commit belum push (${r.unpushedCount}): ${r.unpushedMsgs.slice(0, 2).join("; ")}`);
            }
            if (r.dirtyFiles && r.dirtyFiles.length > 0) {
                const areas = summarizeChangedAreas(r.dirtyFiles);
                const areaText = areas.length > 0 ? areas.join(", ") : "perubahan berkas lokal";
                bullets.push(`Pembaruan pada ${areaText} (${r.dirtyFiles.length} item)`);
            }
            return {
                name: r.name,
                path: r.path,
                host: "VPS 2",
                isRemoteVps2: true,
                branch: r.branch || "main",
                hasDirty: (r.dirtyFiles || []).length > 0,
                unpushedCount: r.unpushedCount || 0,
                customDescription: customEntry?.description || "",
                description: bullets.join(" | ") || "Perubahan siap push.",
                updatedAt: Math.max(r.updatedAt || 0, customEntry?.updatedAt || 0)
            };
        });
    } catch (_) {
        return [];
    }
}

/**
 * Daftarkan / update deskripsi project ke daftar pending push via /pending <project> | <deskripsi>
 */
function registerPendingProject(rawInput, baseDir = config.defaultCwd || "/home/rdev") {
    const clean = (rawInput || "").trim();
    if (!clean) {
        return { ok: false, error: "Format kosong. Gunakan: /pending <nama_project> | <deskripsi perubahan>" };
    }

    let projectName = "";
    let description = "";

    if (clean.includes("|")) {
        const idx = clean.indexOf("|");
        projectName = clean.slice(0, idx).trim();
        description = clean.slice(idx + 1).trim();
    } else if (/\s+-\s+/.test(clean)) {
        const parts = clean.split(/\s+-\s+/);
        projectName = parts[0].trim();
        description = parts.slice(1).join(" - ").trim();
    } else {
        const firstSpace = clean.search(/\s+/);
        if (firstSpace === -1) {
            return {
                ok: false,
                error: `Sertakan deskripsi perubahan setelah nama project.\nContoh:\n<code>/pending ${escapeHtml(clean)} | Perbaiki tampilan mobile & fix API</code>`
            };
        }
        projectName = clean.slice(0, firstSpace).trim();
        description = clean.slice(firstSpace + 1).trim();
    }

    if (!projectName || !description) {
        return { ok: false, error: "Nama project dan deskripsi perubahan tidak boleh kosong." };
    }

    // Cocokkan nama repo lokal (case-insensitive) jika tersedia
    let canonicalName = projectName;
    try {
        const entries = fs.readdirSync(baseDir, { withFileTypes: true });
        const matched = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === projectName.toLowerCase());
        if (matched) canonicalName = matched.name;
    } catch (_) {}

    const store = loadPendingStore();
    store[canonicalName.toLowerCase()] = {
        name: canonicalName,
        description,
        updatedAt: Date.now()
    };
    savePendingStore(store);

    return {
        ok: true,
        name: canonicalName,
        description
    };
}

/**
 * Hapus entri manual dari daftar pending
 */
function removePendingProject(projectName) {
    const clean = (projectName || "").trim().toLowerCase();
    if (!clean) return { ok: false, error: "Sertakan nama project yang ingin dihapus dari daftar pending." };

    const store = loadPendingStore();
    if (!store[clean]) {
        return { ok: false, error: `Project "${projectName}" tidak ada di daftar catatan pending manual.` };
    }
    const removedName = store[clean].name || projectName;
    delete store[clean];
    savePendingStore(store);
    return { ok: true, name: removedName };
}

/**
 * Scan semua project pending (VPS 1 + VPS 2 + catatan /pending)
 */
function scanPendingProjects(baseDir = config.defaultCwd || "/home/rdev") {
    const store = loadPendingStore();
    const isRunningOnVps2 = fs.existsSync("/root/.pm2") && process.env.HOME === "/root";
    const localLabel = isRunningOnVps2 ? "VPS 2" : "VPS 1";

    const localItems = scanLocalRepos(baseDir, localLabel, store);
    const remoteItems = isRunningOnVps2 ? [] : scanVps2Repos(store);

    const items = [...localItems, ...remoteItems];

    // Tambahkan catatan manual yang belum cocok dengan folder repo manapun
    const seenLower = new Set(items.map((it) => it.name.toLowerCase()));
    for (const [key, entry] of Object.entries(store)) {
        if (!seenLower.has(key)) {
            items.push({
                name: entry.name || key,
                path: path.join(baseDir, entry.name || key),
                host: localLabel,
                isRemoteVps2: false,
                branch: "main",
                hasDirty: false,
                unpushedCount: 0,
                customDescription: entry.description,
                description: entry.description,
                manualOnly: true,
                updatedAt: entry.updatedAt || Date.now()
            });
        }
    }

    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
}

function renderPendingMessage(items) {
    if (!items || items.length === 0) {
        return (
            "Semua project sudah bersih dan sinkron ke remote (tidak ada yang pending sebelum push).\n\n" +
            "<i>Gunakan <code>/pending &lt;project&gt; | &lt;deskripsi&gt;</code> untuk mendaftarkan catatan perubahan secara manual.</i>"
        );
    }

    const lines = items.map((item, idx) => (
        `<b>${idx + 1}. ${escapeHtml(item.name)}</b> [<code>${escapeHtml(item.branch)}</code> • ${escapeHtml(item.host)}]\n` +
        `• Perubahan: ${escapeHtml(item.description)}`
    ));

    return (
        `<b>Daftar Project Pending (Sebelum Push)</b>\n\n` +
        `${lines.join("\n\n")}\n\n` +
        `<i>Balas (reply) pesan ini dengan angka (misal: <code>1</code>) untuk langsung commit &amp; push.</i>`
    );
}

function savePendingSession(chatId, messageId, items) {
    pendingSessions.set(`${chatId}:${messageId}`, { items, createdAt: Date.now() });
    pendingSessions.set(`latest:${chatId}`, { items, messageId, createdAt: Date.now() });
}

function getPendingSession(chatId, replyToMessageId) {
    if (replyToMessageId) {
        const exact = pendingSessions.get(`${chatId}:${replyToMessageId}`);
        if (exact) return exact;
    }
    return null;
}

function pushPendingProject(item) {
    if (item.manualOnly && !fs.existsSync(path.join(item.path, ".git"))) {
        const store = loadPendingStore();
        delete store[item.name.toLowerCase()];
        savePendingStore(store);
        return {
            ok: true,
            hash: "catatan",
            details: "Catatan manual diselesaikan & dihapus dari daftar pending (bukan repo git lokal)."
        };
    }

    const safeCommitMsg = (item.customDescription || `chore(${item.name}): sync pending updates`)
        .replace(/["`$]/g, "'")
        .slice(0, 120);

    try {
        let details = "";
        let headHash = "";

        if (item.isRemoteVps2) {
            const remoteScript = [
                `cd "${item.path}"`,
                `if [ -n "$(git status --porcelain)" ]; then git add -A && git commit -m "${safeCommitMsg}"; fi`,
                `if git rev-parse --abbrev-ref @{u} >/dev/null 2>&1; then git push; else git push -u origin "${item.branch}"; fi`,
                `git rev-parse --short HEAD`
            ].join(" && ");

            const out = execFileSync("ssh", [
                "-o", "BatchMode=yes",
                "-o", "ConnectTimeout=10",
                VPS2_HOST,
                remoteScript
            ], { encoding: "utf8", timeout: 60000 }).trim();

            const outLines = out.split("\n").filter(Boolean);
            headHash = outLines.pop() || "pushed";
            details = outLines.join("\n") || "Pushed to remote (VPS 2).";
        } else {
            const logs = [];
            const statusNow = safeExec("git status --porcelain", item.path);
            if (statusNow) {
                execSync("git add -A", { cwd: item.path, encoding: "utf8" });
                const commitOut = execSync(`git commit -m "${safeCommitMsg}"`, {
                    cwd: item.path,
                    encoding: "utf8"
                }).trim();
                logs.push(commitOut.split("\n")[0]);
            }

            const hasUpstream = Boolean(safeExec("git rev-parse --abbrev-ref @{u}", item.path));
            const pushCmd = hasUpstream ? "git push" : `git push -u origin ${item.branch}`;
            const pushOut = execSync(pushCmd, {
                cwd: item.path,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"]
            }).trim();
            if (pushOut) logs.push(pushOut);

            headHash = safeExec("git rev-parse --short HEAD", item.path);
            details = logs.join("\n") || "Pushed to remote.";
        }

        // Bersihkan catatan manual setelah berhasil push
        const store = loadPendingStore();
        if (store[item.name.toLowerCase()]) {
            delete store[item.name.toLowerCase()];
            savePendingStore(store);
        }

        return {
            ok: true,
            hash: headHash,
            details
        };
    } catch (err) {
        const stderr = err.stderr ? String(err.stderr).trim() : err.message;
        return {
            ok: false,
            error: stderr || "Git push gagal."
        };
    }
}

module.exports = {
    scanPendingProjects,
    registerPendingProject,
    removePendingProject,
    renderPendingMessage,
    savePendingSession,
    getPendingSession,
    pushPendingProject
};
