/**
 * Remotion Video Helper & Cloud/Local Render Engine
 * Mengintegrasikan eksekusi dan rendering Remotion dari file Zip
 * Mendukung GitHub Actions Cloud Runner & Local VPS Turbo Render
 */

const fs = require("fs");
const path = require("path");
const { execSync, spawn } = require("child_process");
const https = require("https");

const TEMPLATE_DIR = "/home/rdev/remotion-template";
const RUNNER_REPO_DIR = "/home/rdev/remotion-runner";
const GH_TOKEN_FILE = "/home/rdev/tkn-gh-rhtester.txt";
const GH_OWNER = "rhteaster-ui";
const GH_REPO = "remotion-runner";

/**
 * Baca GitHub Token jika ada
 */
function getGitHubToken() {
    try {
        if (fs.existsSync(GH_TOKEN_FILE)) {
            return fs.readFileSync(GH_TOKEN_FILE, "utf-8").trim();
        }
    } catch (e) {}
    return null;
}

/**
 * Deteksi Entry Point Remotion (src/index.ts, src/Root.tsx, dll)
 */
function findEntryPoint(projectDir) {
    const candidates = [
        "src/index.ts",
        "src/index.tsx",
        "src/index.js",
        "src/index.jsx",
        "src/Root.tsx",
        "src/Root.jsx"
    ];
    for (const rel of candidates) {
        if (fs.existsSync(path.join(projectDir, rel))) return rel;
    }
    return "src/index.ts";
}

/**
 * Deteksi Nama Komposisi secara cerdas
 */
function autoDetectComposition(projectDir) {
    try {
        const pkgPath = path.join(projectDir, "package.json");
        if (fs.existsSync(pkgPath)) {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
            const m = pkg.scripts?.render?.match(/render\s+([A-Za-z0-9_-]+)/);
            if (m && m[1]) return m[1];
        }
    } catch (e) {}

    const candidates = [
        "src/Root.tsx",
        "src/Root.jsx",
        "src/index.ts",
        "src/index.tsx",
        "src/Main.tsx"
    ];

    for (const rel of candidates) {
        const full = path.join(projectDir, rel);
        if (fs.existsSync(full)) {
            const content = fs.readFileSync(full, "utf-8");
            const m = content.match(/<Composition[^>]*id=["']([^"']+)["']/i) ||
                      content.match(/Composition\s*,\s*id:\s*["']([^"']+)["']/i);
            if (m && m[1]) return m[1];
        }
    }

    return "RhmtReview";
}

/**
 * Eksekusi command HTTP GitHub API secara rapi
 */
function githubApiRequest(endpoint, method = "GET", data = null, token = null) {
    return new Promise((resolve, reject) => {
        const tkn = token || getGitHubToken();
        const options = {
            hostname: "api.github.com",
            path: endpoint,
            method: method,
            headers: {
                "User-Agent": "wa-agent-bot-remotion",
                "Accept": "application/vnd.github.v3+json",
                ...(tkn ? { "Authorization": `token ${tkn}` } : {})
            }
        };

        if (data) {
            const payload = JSON.stringify(data);
            options.headers["Content-Type"] = "application/json";
            options.headers["Content-Length"] = Buffer.byteLength(payload);
        }

        const req = https.request(options, (res) => {
            let body = "";
            res.on("data", (chunk) => body += chunk);
            res.on("end", () => {
                try {
                    const parsed = body ? JSON.parse(body) : null;
                    resolve({ statusCode: res.statusCode, headers: res.headers, data: parsed, raw: body });
                } catch (e) {
                    resolve({ statusCode: res.statusCode, headers: res.headers, raw: body });
                }
            });
        });

        req.on("error", reject);
        if (data) req.write(JSON.stringify(data));
        req.end();
    });
}

/**
 * Normalisasi struktur folder hasil extract zip
 */
function normalizeProjectDirectory(targetDir) {
    const items = fs.readdirSync(targetDir).filter(f => !f.startsWith("."));
    if (items.length === 1) {
        const singleSub = path.join(targetDir, items[0]);
        if (fs.statSync(singleSub).isDirectory()) {
            // Pindahkan seluruh isi subfolder ke root targetDir
            const subItems = fs.readdirSync(singleSub);
            for (const sub of subItems) {
                fs.renameSync(path.join(singleSub, sub), path.join(targetDir, sub));
            }
            try { fs.rmdirSync(singleSub); } catch (e) {}
        }
    }

    // Pastikan node_modules tersedia via symlink dari template agar cepat
    const nmPath = path.join(targetDir, "node_modules");
    if (!fs.existsSync(nmPath) && fs.existsSync(path.join(TEMPLATE_DIR, "node_modules"))) {
        try {
            fs.symlinkSync(path.join(TEMPLATE_DIR, "node_modules"), nmPath, "dir");
        } catch (e) {
            // fallback copy jika symlink gagal
        }
    }

    // Auto-detect & auto-install dependensi proyek yang belum ada di template
    const pkgPath = path.join(targetDir, "package.json");
    if (fs.existsSync(pkgPath)) {
        try {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
            const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
            const missing = [];
            for (const dep of Object.keys(deps)) {
                if (dep.startsWith("@types/")) continue;
                const depFolder = path.join(TEMPLATE_DIR, "node_modules", dep);
                if (!fs.existsSync(depFolder)) {
                    missing.push(dep);
                }
            }
            if (missing.length > 0) {
                console.log(`[Remotion Helper] Auto-installing missing deps into template: ${missing.join(" ")}`);
                execSync(`cd "${TEMPLATE_DIR}" && bun add ${missing.join(" ")}`, { stdio: "ignore" });
            }
        } catch (e) {
            console.error("[Remotion Helper] Dep check warning:", e.message);
        }
    }

    // Auto-patch bug null context di ui.tsx jika ditemukan
    const uiPath = path.join(targetDir, "src", "ui.tsx");
    if (fs.existsSync(uiPath)) {
        try {
            let uiContent = fs.readFileSync(uiPath, "utf-8");
            if (uiContent.includes("createContext<Ctx>(null as unknown as Ctx)")) {
                const safeCtx = `type Ctx = {mode: Mode; p: Pal; idx: number; cue: (kw: string, fb?: number) => number};
const defaultCtx: Ctx = {
  mode: 'light',
  p: P.light,
  idx: 0,
  cue: (kw: string, fb = 30) => {
    try {
      const k = kw.toLowerCase().replace(/[^a-z0-9]/g, '');
      for (const sc of TL.scenes) {
        const i = sc.words.findIndex((w) => w.t.toLowerCase().replace(/[^a-z0-9]/g, '').includes(k));
        if (i >= 0) return Math.round((TL.lead + sc.words[i].s) * FPS);
      }
    } catch (_) {}
    return fb;
  },
};
const SceneCtx = createContext<Ctx>(defaultCtx);
export const useScene = () => useContext(SceneCtx) || defaultCtx;`;
                uiContent = uiContent.replace(
                    /type Ctx = \{mode: Mode; p: Pal; idx: number; cue: \(kw: string, fb\?: number\) => number\};\s*const SceneCtx = createContext<Ctx>\(null as unknown as Ctx\);\s*export const useScene = \(\) => useContext\(SceneCtx\);/,
                    safeCtx
                );
                fs.writeFileSync(uiPath, uiContent);
                console.log("[Remotion Helper] Auto-patched SceneCtx in ui.tsx!");
            }
        } catch (e) {
            console.error("[Remotion Helper] Auto-patch error:", e.message);
        }
    }

    // Auto-generate TTS audio jika ada script make.sh, tts.py, atau tts/generate_tts.py
    const makeSh = path.join(targetDir, "make.sh");
    if (fs.existsSync(makeSh)) {
        console.log("[Remotion Helper] Menjalankan make.sh pipeline (TTS + Subtitle + Sound)...");
        try {
            execSync(`cd "${targetDir}" && bash make.sh`, { stdio: "ignore" });
        } catch (e) {
            console.error("[Remotion Helper] make.sh warning:", e.message);
        }
    }

    const ttsGenScript = path.join(targetDir, "tts", "generate_tts.py");
    if (fs.existsSync(ttsGenScript)) {
        console.log("[Remotion Helper] Menjalankan tts/generate_tts.py pipeline...");
        try {
            execSync(`cd "${targetDir}" && python3 tts/generate_tts.py`, { stdio: "ignore" });
            const buildSub = path.join(targetDir, "pipeline", "build_subtitles.py");
            if (fs.existsSync(buildSub)) {
                execSync(`cd "${targetDir}" && python3 pipeline/build_subtitles.py`, { stdio: "ignore" });
            }
            const buildSnd = path.join(targetDir, "pipeline", "build_sound.py");
            if (fs.existsSync(buildSnd)) {
                execSync(`cd "${targetDir}" && python3 pipeline/build_sound.py`, { stdio: "ignore" });
            }
        } catch (e) {
            console.error("[Remotion Helper] TTS pipeline warning:", e.message);
        }
    }

    const ttsScript = path.join(targetDir, "scripts", "tts.py");
    const voDir = path.join(targetDir, "public", "vo");
    if (fs.existsSync(ttsScript)) {
        const hasVoFiles = fs.existsSync(voDir) && fs.readdirSync(voDir).filter(f => f.endsWith(".mp3")).length > 0;
        if (!hasVoFiles) {
            console.log("[Remotion Helper] Auto-generating TTS voice-overs via scripts/tts.py...");
            try {
                execSync(`cd "${targetDir}" && python3 scripts/tts.py`, { stdio: "ignore" });
            } catch (e) {
                console.error("[Remotion Helper] TTS warning:", e.message);
            }
        }
    }

    // Scaffold starter files jika direktori src belum memiliki file entry point
    const srcDir = path.join(targetDir, "src");
    if (!fs.existsSync(srcDir)) {
        fs.mkdirSync(srcDir, { recursive: true });
    }
    const templateSrc = path.join(TEMPLATE_DIR, "src");
    if (fs.existsSync(templateSrc)) {
        for (const f of ["index.ts", "Root.tsx", "theme.ts"]) {
            const targetF = path.join(srcDir, f);
            const sourceF = path.join(templateSrc, f);
            if (!fs.existsSync(targetF) && fs.existsSync(sourceF)) {
                fs.copyFileSync(sourceF, targetF);
            }
        }
    }

    // Jika tidak ada package.json, gunakan dari template
    if (!fs.existsSync(path.join(targetDir, "package.json")) && fs.existsSync(path.join(TEMPLATE_DIR, "package.json"))) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, "package.json"), path.join(targetDir, "package.json"));
    }
    if (!fs.existsSync(path.join(targetDir, "remotion.config.ts")) && fs.existsSync(path.join(TEMPLATE_DIR, "remotion.config.ts"))) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, "remotion.config.ts"), path.join(targetDir, "remotion.config.ts"));
    }
    if (!fs.existsSync(path.join(targetDir, "tsconfig.json")) && fs.existsSync(path.join(TEMPLATE_DIR, "tsconfig.json"))) {
        fs.copyFileSync(path.join(TEMPLATE_DIR, "tsconfig.json"), path.join(targetDir, "tsconfig.json"));
    }
}

/**
 * Handler Utama untuk Command /remotion & .remotion
 */
async function handleRemotionCommand(sock, remoteJid, msg, trimmed, downloadMediaMessage, pino, isOwner) {
    if (!isOwner) {
        await sock.sendMessage(remoteJid, {
            text: `⛔ *Akses Khusus Owner*\n\nFitur render video Remotion hanya dapat diakses oleh Tuan Rahmat.`
        }, { quoted: msg });
        return;
    }

    // Parse options & flags
    const args = trimmed.replace(/^\/?\.?(remotion|render)\s*/i, "").trim().split(/\s+/).filter(Boolean);
    const flags = {
        isDefault: false,
        isGha: false,
        isLocal: false,
        isPreview: false,
        scale: "1",
        crf: "24",
        stillFrame: null,
        composition: null
    };

    for (const arg of args) {
        if (arg === "default" || arg === "template") flags.isDefault = true;
        else if (arg === "--gha" || arg === "--cloud" || arg === "--action") flags.isGha = true;
        else if (arg === "--local" || arg === "--vps") flags.isLocal = true;
        else if (arg === "--preview" || arg === "-p") flags.isPreview = true;
        else if (arg.startsWith("--scale=")) flags.scale = arg.split("=")[1];
        else if (arg.startsWith("--crf=")) flags.crf = arg.split("=")[1];
        else if (arg.startsWith("--still=")) flags.stillFrame = parseInt(arg.split("=")[1], 10);
        else if (arg === "--still") flags.stillFrame = 150;
        else if (!arg.startsWith("-")) flags.composition = arg;
    }

    // Deteksi Zip Input (langsung di pesan atau quoted)
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo ||
                        msg.message?.imageMessage?.contextInfo ||
                        msg.message?.documentMessage?.contextInfo;
    const quotedMsgRaw = contextInfo?.quotedMessage;

    let targetDoc = null;
    let isQuotedTarget = false;

    if (msg.message?.documentMessage) {
        targetDoc = msg.message.documentMessage;
    } else if (quotedMsgRaw) {
        const qDoc = quotedMsgRaw.documentMessage || quotedMsgRaw.viewOnceMessage?.message?.documentMessage;
        if (qDoc) {
            targetDoc = qDoc;
            isQuotedTarget = true;
        }
    }

    // Jika tidak ada Zip dan tidak minta template default
    if (!targetDoc && !flags.isDefault) {
        await sock.sendMessage(remoteJid, {
            text: `🎬 *REMOTION VIDEO RENDER ENGINE* 🚀\n\n` +
                  `Tools otomatis untuk mengecek, menyusun, dan me-render video Remotion dari file Zip.\n\n` +
                  `*Cara Penggunaan:*\n` +
                  `1. *Kirim Zip:* Kirim file dokumen \`.zip\` dengan caption \`/remotion\`\n` +
                  `2. *Reply Zip:* Reply file dokumen \`.zip\` yang ada lalu ketik \`/remotion\`\n` +
                  `3. *Template Bawaan:* Ketik \`/remotion default\` untuk render proyek \`rhmt-review\` yang sudah terpasang.\n\n` +
                  `*Opsi Eksekusi Tambahan:*\n` +
                  `• \`/remotion [Komposisi]\` (Contoh: \`/remotion RhmtReview\`)\n` +
                  `• \`/remotion --preview\` (Render cuplikan cepat 10 detik)\n` +
                  `• \`/remotion --scale=0.5\` (Render resolusi 540p super cepat)\n` +
                  `• \`/remotion --still=150\` (Ambil thumbnail gambar frame 150)\n` +
                  `• \`/remotion --gha\` (Gunakan GitHub Actions Cloud Runner)\n` +
                  `• \`/remotion --local\` (Gunakan Render Turbo VPS Lokal)`
        }, { quoted: msg });
        return;
    }

    // Beri reaksi proses ⏳
    try {
        await sock.sendMessage(remoteJid, { react: { text: "⏳", key: msg.key } });
    } catch (e) {}

    const taskId = "remotion_" + Date.now();
    const taskDir = path.join("/home/rdev/wa-agent-bot/temp_tasks", taskId);
    fs.mkdirSync(taskDir, { recursive: true });

    let zipFileName = "rhmt-review.zip (Template Bawaan)";

    try {
        if (targetDoc) {
            zipFileName = targetDoc.fileName || "project.zip";
            await sock.sendMessage(remoteJid, {
                text: `📦 *REMOTION ENGINE:* Mengunduh & mengekstrak file \`${zipFileName}\`...`
            }, { quoted: msg });

            const buffer = await downloadMediaMessage(
                isQuotedTarget ? { message: quotedMsgRaw } : msg,
                "buffer",
                {},
                { logger: pino({ level: "silent" }) }
            );

            if (!buffer || buffer.length === 0) {
                throw new Error("Gagal mengunduh file Zip dari WhatsApp.");
            }

            const zipPath = path.join(taskDir, "input_project.zip");
            fs.writeFileSync(zipPath, buffer);

            // Ekstrak dengan unzip linux
            execSync(`unzip -o -q "${zipPath}" -d "${taskDir}"`, { stdio: "ignore" });
            try { fs.unlinkSync(zipPath); } catch (e) {}

            normalizeProjectDirectory(taskDir);
        } else {
            // Gunakan template default
            await sock.sendMessage(remoteJid, {
                text: `📦 *REMOTION ENGINE:* Memuat template proyek bawaan \`rhmt-review\`...`
            }, { quoted: msg });

            execSync(`cp -r ${TEMPLATE_DIR}/* "${taskDir}/"`, { stdio: "ignore" });
            normalizeProjectDirectory(taskDir);
        }

        const composition = flags.composition || autoDetectComposition(taskDir);
        const outDir = path.join(taskDir, "out");
        fs.mkdirSync(outDir, { recursive: true });

        // JIKA MINTA THUMBNAIL / STILL FRAME
        if (flags.stillFrame !== null) {
            const frameNum = flags.stillFrame || 150;
            const thumbPath = path.join(outDir, `thumb_frame_${frameNum}.png`);

            await sock.sendMessage(remoteJid, {
                text: `📸 *Me-render Still Frame ${frameNum}* untuk komposisi \`${composition}\`...`
            }, { quoted: msg });

            const cliBin = path.join(TEMPLATE_DIR, "node_modules", ".bin", "remotion");
            const entryPoint = findEntryPoint(taskDir);
            const stillCmd = `"${cliBin}" still "${entryPoint}" "${composition}" "${thumbPath}" --frame=${frameNum} --overwrite`;
            execSync(stillCmd, { cwd: taskDir, stdio: "inherit" });

            if (fs.existsSync(thumbPath)) {
                const imgBuf = fs.readFileSync(thumbPath);
                await sock.sendMessage(remoteJid, {
                    image: imgBuf,
                    caption: `📸 *THUMBNAIL REMOTION SELESAI!*\n\n• *Komposisi:* \`${composition}\`\n• *Frame:* \`${frameNum}\`\n• *Proyek:* \`${zipFileName}\``
                }, { quoted: msg });
                try { execSync(`rm -rf "${taskDir}"`); } catch (e) {}
                return;
            } else {
                throw new Error("Thumbnail tidak berhasil dihasilkan.");
            }
        }

        // PENENTUAN ENGINE (GITHUB ACTIONS vs LOCAL VPS)
        const ghToken = getGitHubToken();
        let useGha = flags.isGha;

        if (!flags.isLocal && !useGha && ghToken) {
            // Cek apakah GitHub Actions workflow tersedia
            try {
                const wfRes = await githubApiRequest(`/repos/${GH_OWNER}/${GH_REPO}/actions/workflows`);
                if (wfRes.statusCode === 200 && wfRes.data?.total_count > 0) {
                    useGha = true;
                }
            } catch (e) {}
        }

        const videoOutPath = path.join(outDir, "hasil.mp4");

        // 1. ENGINE GITHUB ACTIONS (CLOUD RUNNER)
        if (useGha) {
            await sock.sendMessage(remoteJid, {
                text: `🚀 *REMOTION CLOUD RUNNER (GITHUB ACTIONS)*\n\n` +
                      `• *Proyek:* \`${zipFileName}\`\n` +
                      `• *Komposisi:* \`${composition}\`\n` +
                      `• *Runner:* Ubuntu 4-vCPU Cloud Runner\n` +
                      `⏳ Mengirim job render ke GitHub Actions...`
            }, { quoted: msg });

            const ghaSuccess = await renderViaGitHubActions(taskDir, composition, flags, videoOutPath, sock, remoteJid, msg);

            if (ghaSuccess && fs.existsSync(videoOutPath)) {
                await sendRenderedVideo(sock, remoteJid, msg, videoOutPath, composition, zipFileName, "GitHub Actions Cloud (4 vCPU)");
                try { execSync(`rm -rf "${taskDir}"`); } catch (e) {}
                return;
            } else {
                await sock.sendMessage(remoteJid, {
                    text: `⚠️ *GitHub Actions Runner sibuk/terkendala.* Mengalihkan render ke *Local VPS Turbo Render*...`
                }, { quoted: msg });
            }
        }

        // 2. ENGINE LOCAL VPS TURBO RENDER
        await sock.sendMessage(remoteJid, {
            text: `⚡ *REMOTION VPS TURBO RENDER*\n\n` +
                  `• *Proyek:* \`${zipFileName}\`\n` +
                  `• *Komposisi:* \`${composition}\`\n` +
                  `• *Scale:* \`${flags.isPreview ? "0.5 (Preview Cepat)" : flags.scale}\`\n` +
                  `• *CRF:* \`${flags.crf}\`\n` +
                  `⏳ Sedang me-render video di VPS... Mohon tunggu sebentar.`
        }, { quoted: msg });

        const localResult = await renderViaLocalVps(taskDir, composition, flags, videoOutPath);

        if (localResult && localResult.success && fs.existsSync(videoOutPath)) {
            await sendRenderedVideo(sock, remoteJid, msg, videoOutPath, composition, zipFileName, "Local VPS Turbo Engine");
        } else {
            throw new Error((localResult && localResult.error) || "Proses render lokal tidak menghasilkan file video.");
        }

    } catch (err) {
        console.error("Error Remotion:", err);
        await sock.sendMessage(remoteJid, {
            text: `❌ *GAGAL ME-RENDER VIDEO REMOTION*\n\n*Penyebab:* ${err.message || err}\n\nPastikan struktur folder proyek Remotion valid (memiliki komponen komposisi atau \`src/Root.tsx\`).`
        }, { quoted: msg });
    } finally {
        try { execSync(`rm -rf "${taskDir}"`); } catch (e) {}
    }
}

/**
 * Render Menggunakan Local VPS
 */
async function renderViaLocalVps(taskDir, composition, flags, outputPath) {
    return new Promise((resolve) => {
        const cliBin = path.join(TEMPLATE_DIR, "node_modules", ".bin", "remotion");
        const scaleVal = flags.isPreview ? "0.5" : (flags.scale || "1");
        const crfVal = flags.crf || "24";
        const entryPoint = findEntryPoint(taskDir);

        let args = [
            "render",
            entryPoint,
            composition,
            outputPath,
            `--scale=${scaleVal}`,
            `--crf=${crfVal}`,
            "--concurrency=2",
            "--gl=angle",
            "--overwrite"
        ];

        if (flags.isPreview) {
            args.push("--frames=0-300"); // 10 detik pertama untuk preview
        }

        console.log(`[Remotion Local] Spawning: ${cliBin} ${args.join(" ")}`);
        const proc = spawn(cliBin, args, { cwd: taskDir, stdio: ["ignore", "pipe", "pipe"] });

        let stdoutBuf = "";
        let stderrBuf = "";

        proc.stdout.on("data", (chunk) => {
            stdoutBuf += chunk.toString();
            process.stdout.write(chunk);
        });

        proc.stderr.on("data", (chunk) => {
            stderrBuf += chunk.toString();
            process.stderr.write(chunk);
        });

        proc.on("close", (code) => {
            if (code === 0 && fs.existsSync(outputPath)) {
                resolve({ success: true });
            } else {
                let errReason = "";
                const combined = stderrBuf + "\n" + stdoutBuf;
                const matchModule = combined.match(/Can't resolve '([^']+)'/i) || combined.match(/Cannot find module '([^']+)'/i);
                if (matchModule) {
                    errReason = `Modul package '${matchModule[1]}' belum terpasang atau tidak ditemukan.`;
                } else {
                    const lines = combined.split("\n").filter(l => l.includes("Error:") || l.includes("SyntaxError") || l.includes("Failed") || l.includes("error"));
                    if (lines.length > 0) {
                        errReason = lines.slice(0, 3).join("\n").replace(new RegExp(taskDir, "g"), ".");
                    } else {
                        errReason = `Proses render keluar dengan kode exit ${code}.`;
                    }
                }
                resolve({ success: false, error: errReason });
            }
        });

        proc.on("error", (e) => {
            console.error("[Remotion Local Error]:", e);
            resolve({ success: false, error: e.message });
        });
    });
}

/**
 * Render Menggunakan GitHub Actions Cloud Runner
 */
async function renderViaGitHubActions(taskDir, composition, flags, outputPath, sock, remoteJid, msg) {
    const token = getGitHubToken();
    if (!token) return false;

    try {
        // Cek workflow render.yml
        const wfCheck = await githubApiRequest(`/repos/${GH_OWNER}/${GH_REPO}/actions/workflows/render.yml`);
        if (wfCheck.statusCode !== 200) {
            console.log("[Remotion GHA] Workflow render.yml belum aktif di GitHub");
            return false;
        }

        // Trigger workflow dispatch
        const dispatchRes = await githubApiRequest(
            `/repos/${GH_OWNER}/${GH_REPO}/actions/workflows/render.yml/dispatches`,
            "POST",
            {
                ref: "main",
                inputs: {
                    composition: composition,
                    scale: flags.isPreview ? "0.5" : flags.scale,
                    crf: flags.crf
                }
            }
        );

        if (dispatchRes.statusCode !== 204 && dispatchRes.statusCode !== 200) {
            console.log("[Remotion GHA] Dispatch gagal:", dispatchRes.statusCode, dispatchRes.raw);
            return false;
        }

        console.log("[Remotion GHA] Workflow dispatch berhasil ditrigger!");

        // Tunggu workflow mulai berjalan & polling
        let runId = null;
        for (let i = 0; i < 6; i++) {
            await new Promise(r => setTimeout(r, 3000));
            const runsRes = await githubApiRequest(`/repos/${GH_OWNER}/${GH_REPO}/actions/runs?per_page=3`);
            if (runsRes.statusCode === 200 && runsRes.data?.workflow_runs?.length > 0) {
                const latestRun = runsRes.data.workflow_runs[0];
                if (Date.now() - new Date(latestRun.created_at).getTime() < 60000) {
                    runId = latestRun.id;
                    break;
                }
            }
        }

        if (!runId) {
            console.log("[Remotion GHA] Tidak menemukan run_id baru.");
            return false;
        }

        // Poll status workflow hingga selesai (maksimal 15 menit)
        const maxWaitMs = 15 * 60 * 1000;
        const startPoll = Date.now();
        let isSuccess = false;

        while (Date.now() - startPoll < maxWaitMs) {
            await new Promise(r => setTimeout(r, 6000));
            const runInfo = await githubApiRequest(`/repos/${GH_OWNER}/${GH_REPO}/actions/runs/${runId}`);
            if (runInfo.statusCode === 200 && runInfo.data) {
                const status = runInfo.data.status;
                const conclusion = runInfo.data.conclusion;

                console.log(`[Remotion GHA] Run #${runId} Status: ${status}, Conclusion: ${conclusion}`);

                if (status === "completed") {
                    if (conclusion === "success") {
                        isSuccess = true;
                    }
                    break;
                }
            }
        }

        if (!isSuccess) return false;

        // Ambil artifacts hasil render
        const artRes = await githubApiRequest(`/repos/${GH_OWNER}/${GH_REPO}/actions/runs/${runId}/artifacts`);
        if (artRes.statusCode !== 200 || !artRes.data?.artifacts?.length) {
            return false;
        }

        const videoArt = artRes.data.artifacts.find(a => a.name === "remotion-video") || artRes.data.artifacts[0];
        if (!videoArt) return false;

        // Download artifact zip
        const artZipPath = path.join(taskDir, "artifact.zip");
        const downloadSuccess = await downloadGitHubArtifact(videoArt.archive_download_url, token, artZipPath);
        if (!downloadSuccess || !fs.existsSync(artZipPath)) return false;

        // Extract artifact zip
        const artExtractDir = path.join(taskDir, "art_extracted");
        fs.mkdirSync(artExtractDir, { recursive: true });
        execSync(`unzip -o -q "${artZipPath}" -d "${artExtractDir}"`, { stdio: "ignore" });

        // Cari file .mp4
        const files = fs.readdirSync(artExtractDir);
        const mp4File = files.find(f => f.endsWith(".mp4"));
        if (mp4File) {
            fs.copyFileSync(path.join(artExtractDir, mp4File), outputPath);
            return true;
        }

        return false;
    } catch (e) {
        console.error("[Remotion GHA Error]:", e);
        return false;
    }
}

/**
 * Download Artifact GitHub API dengan mengikuti redirect
 */
function downloadGitHubArtifact(url, token, destPath) {
    return new Promise((resolve) => {
        const file = fs.createWriteStream(destPath);
        const request = https.get(url, {
            headers: {
                "User-Agent": "wa-agent-bot-remotion",
                "Authorization": `token ${token}`
            }
        }, (res) => {
            // Handle redirect (GitHub artifacts me-redirect ke blob storage AWS S3/Azure)
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                https.get(res.headers.location, (redirectRes) => {
                    redirectRes.pipe(file);
                    file.on("finish", () => {
                        file.close(() => resolve(true));
                    });
                }).on("error", () => resolve(false));
                return;
            }

            if (res.statusCode === 200) {
                res.pipe(file);
                file.on("finish", () => {
                    file.close(() => resolve(true));
                });
            } else {
                resolve(false);
            }
        });

        request.on("error", () => resolve(false));
    });
}

/**
 * Kirim file Video ke WhatsApp
 */
async function sendRenderedVideo(sock, remoteJid, msg, videoPath, composition, zipName, engineName) {
    const stats = fs.statSync(videoPath);
    const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);
    const videoBuffer = fs.readFileSync(videoPath);

    const caption = `🎬 *VIDEO REMOTION BERHASIL DI-RENDER!* 🚀\n\n` +
                    `• *Proyek:* \`${zipName}\`\n` +
                    `• *Komposisi:* \`${composition}\`\n` +
                    `• *Ukuran File:* \`${sizeMb} MB\`\n` +
                    `• *Render Engine:* \`${engineName}\`\n\n` +
                    `_Siap ditinjau, Tuan!_ ✨`;

    if (stats.size < 60 * 1024 * 1024) {
        // Kirim sebagai video langsung di player WhatsApp
        await sock.sendMessage(remoteJid, {
            video: videoBuffer,
            caption: caption,
            mimetype: "video/mp4"
        }, { quoted: msg });
    } else {
        // Kirim sebagai berkas dokumen jika ukuran besar
        await sock.sendMessage(remoteJid, {
            document: videoBuffer,
            fileName: `${composition}.mp4`,
            caption: caption,
            mimetype: "video/mp4"
        }, { quoted: msg });
    }
}

module.exports = {
    handleRemotionCommand,
    autoDetectComposition,
    renderViaLocalVps,
    renderViaGitHubActions
};
