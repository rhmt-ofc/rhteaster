const { spawn } = require("child_process");
const readline = require("readline");
const path = require("path");
const config = require("../config");
const { getActiveModel } = require("./modelManager");
const { syncTokenToVps2 } = require("./accountManager");

/**
 * Format nama tool menjadi deskripsi progres yang rapi dan informatif
 */
function formatToolAction(stepNum, toolName, params = {}, toolSummary = "") {
    const num = `[${String(stepNum).padStart(2, "0")}]`;

    if (toolSummary) {
        return `${num} ${toolSummary}`;
    }

    switch (toolName) {
        case "search_web": {
            const q = params.query ? `"${params.query.substring(0, 40)}"` : "web";
            return `${num} Menelusuri web: ${q}`;
        }
        case "run_command": {
            const cmd = (params.CommandLine || "").replace(/\n/g, " ").trim();
            if (cmd.includes("curl") || cmd.includes("wget")) {
                return `${num} Mengambil data remote/web...`;
            } else if (cmd.includes("git ")) {
                return `${num} Operasi git: ${cmd.substring(0, 35)}`;
            } else if (cmd.includes("npm ") || cmd.includes("bun ") || cmd.includes("node ")) {
                return `${num} Eksekusi runtime: ${cmd.substring(0, 35)}`;
            } else if (cmd.includes("pm2 ")) {
                return `${num} Manajemen PM2: ${cmd.substring(0, 35)}`;
            }
            return `${num} Eksekusi bash: ${cmd.substring(0, 35)}...`;
        }
        case "read_file":
        case "view_file": {
            const fileName = params.Path ? path.basename(params.Path) : "berkas";
            return `${num} Membaca file: ${fileName}`;
        }
        case "write_file":
        case "edit_file":
        case "replace_file_content":
        case "sed_file":
        case "write_to_file": {
            const fileName = params.Path ? path.basename(params.Path) : "berkas";
            return `${num} Menulis/mengedit: ${fileName}`;
        }
        case "list_dir":
        case "find_by_name": {
            const dir = params.Path ? path.basename(params.Path) : "direktori";
            return `${num} Memeriksa direktori: ${dir}`;
        }
        case "invoke_subagent": {
            const role = params.Role || params.TypeName || "subagent";
            return `${num} Memanggil subagent: ${role}`;
        }
        default:
            return `${num} Memproses backend: ${toolName}`;
    }
}

/**
 * Eksekusi prompt AI / Agent menggunakan Antigravity (agy) engine dengan Real-Time Streaming Progress
 */
function runAgyTask(prompt, options = {}) {
    let childProcess = null;
    let isManuallyAborted = false;
    let rejectPromise = null;

    const taskPromise = new Promise((resolve, reject) => {
        rejectPromise = reject;
        const {
            effort = "medium",
            timeoutMs = 120 * 60 * 1000,
            cwd = config.defaultCwd,
            conversationId = null,
            isResuming = false,
            onStep = null,     // callback(stepText, stepNum, stepsHistory)
            onProgress = null, // callback raw text jika ada
            onChild = null     // callback(childProcess)
        } = options;

        const isFastMode = effort === "low";
        const useRemoteVps2 = options.remote !== undefined ? Boolean(options.remote) : !isFastMode;
        const model = options.model || (isFastMode ? "gemini-3.8-flash-low" : getActiveModel());

        const shellEscape = (str) => `'${String(str).replace(/'/g, `'\\''`)}'`;

        const systemPersona = (
            `Identitas kamu: Kamu adalah Agency, asisten AI Super-Admin & DevOps pribadi yang setia dan cerdas, melayani Tuan Rahmat (Owner).\n` +
            `Panggilan: Panggil dengan "Tuan" secara solutif, sopan, dan profesional.\n` +
            `Kewenangan: Akses penuh ke sistem VPS Linux (${useRemoteVps2 ? "/root di VPS 2 Worker" : "/home/rdev di VPS 1 Control"}), bash shell, git repositori, modifikasi berkas, web search, dan monitoring proses.\n` +
            `Standar UI/Desain: Untuk setiap tugas pembuatan/redesign web atau dashboard, WAJIB baca dan terapkan skill ui-ux-kit / hallmark serta aturan anti_slop_design.md (dilarang template dark-navy radial glow, wajib fitur operasional nyata, dan verifikasi tampilan di browser).\n` +
            `Gaya komunikasi: Luwes, sigap, langsung to the point tanpa basa-basi kaku.\n` +
            `ATURAN OUTPUT: Tuliskan respon yang rapi dan mudah dibaca di Telegram. Hindari format LaTeX ($) dan tautan file:///... Berikan jawaban yang tuntas dan solutif.`
        );

        const fullInstruction = (isResuming && conversationId)
            ? `Instruksi lanjutan dari Tuan Rahmat: "${prompt}"`
            : `${systemPersona}\n\nInstruksi dari Tuan Rahmat: "${prompt}"`;

        const args = [];
        if (isResuming && conversationId) {
            args.push("--conversation", conversationId);
        }

        args.push(
            "-p", fullInstruction,
            "--model", model,
            "--output-format", "stream-json",
            "--dangerously-skip-permissions"
        );

        if (isFastMode) {
            args.push("--effort", "low", "--disable-slash-commands");
        }

        // Sanitasi environment agar tidak bentrok dengan session IDE/CLI lain
        const cleanEnv = { ...process.env };
        delete cleanEnv.ANTIGRAVITY_CONVERSATION_ID;
        delete cleanEnv.ANTIGRAVITY_TRAJECTORY_ID;
        delete cleanEnv.ANTIGRAVITY_SOURCE_METADATA;
        cleanEnv.PATH = `/home/rdev/.local/bin:/home/rdev/.bun/bin:${process.env.PATH || ""}`;

        let child;
        if (useRemoteVps2) {
            syncTokenToVps2();
            const remoteCwd = options.remoteCwd || "/root";
            const remoteCmd = `cd ${shellEscape(remoteCwd)} && /usr/local/bin/agy ${args.map(shellEscape).join(" ")}`;
            child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", "vps2", remoteCmd], {
                cwd,
                env: cleanEnv,
                detached: true
            });
        } else {
            child = spawn(config.agyBin, args, {
                cwd,
                env: cleanEnv,
                detached: true
            });
        }
        childProcess = child;

        if (typeof onChild === "function") {
            try { onChild(child); } catch (_) {}
        }

        let detectedConvId = conversationId || null;
        let finalResponse = "";
        let streamedResponse = "";
        let stderr = "";
        let isTimedOut = false;
        let isResolved = false;
        let realStepCount = 0;
        const stepsHistory = [];

        const finishResolve = (resText) => {
            if (isResolved || isManuallyAborted) return;
            isResolved = true;
            clearTimeout(timer);
            const textOut = (resText || "").trim() || "(Tidak ada balasan dari agen)";
            resolve({
                text: textOut,
                conversationId: detectedConvId,
                toString() { return this.text; }
            });
        };

        const timer = setTimeout(() => {
            isTimedOut = true;
            try {
                process.kill(-child.pid, "SIGTERM");
            } catch (_) {
                try { child.kill("SIGTERM"); } catch (_) {}
            }
            setTimeout(() => {
                try {
                    process.kill(-child.pid, "SIGKILL");
                } catch (_) {
                    try { child.kill("SIGKILL"); } catch (_) {}
                }
            }, 2500);
            reject(new Error(`Timeout eksekusi AI (${Math.round(timeoutMs / 60000)} menit)`));
        }, timeoutMs);

        const rl = readline.createInterface({ input: child.stdout });

        rl.on("line", (line) => {
            if (!line.trim() || isManuallyAborted) return;
            try {
                const data = JSON.parse(line);

                if (data.conversation_id) {
                    detectedConvId = data.conversation_id;
                }

                if (data.event === "step_update" && data.step_update) {
                    const step = data.step_update;

                    if (step.conversation_id) {
                        detectedConvId = step.conversation_id;
                    }

                    if (step.step_type === "agent_response" && step.text_delta) {
                        streamedResponse += step.text_delta;
                    }

                    if (step.step_type === "tool" && step.state === "ACTIVE") {
                        realStepCount++;
                        const toolName = step.tool_name || "system";
                        const params = step.tool_info?.parameters || {};
                        const toolSummary = step.tool_info?.toolSummary || "";

                        const stepText = formatToolAction(realStepCount, toolName, params, toolSummary);
                        stepsHistory.push(stepText);

                        if (typeof onStep === "function") {
                            try {
                                onStep(stepText, realStepCount, stepsHistory);
                            } catch (cbErr) {
                                console.error("[STEP CALLBACK ERROR]", cbErr.message);
                            }
                        }
                    }
                }

                if (data.event === "result" && data.result) {
                    if (data.result.conversation_id) {
                        detectedConvId = data.result.conversation_id;
                    }
                    if (data.result.response) {
                        finalResponse = data.result.response;
                    }
                    if (data.result.status === "ERROR" && !isTimedOut && !isManuallyAborted) {
                        stderr = data.result.error || data.result.message || "Eksekusi agen menghasilkan status ERROR.";
                    }
                    // Selesaikan langsung begitu hasil akhir diterima dari mesin tanpa delay close
                    if (finalResponse) {
                        finishResolve(finalResponse);
                    }
                }

                if (data.event === "error" && !isTimedOut && !isManuallyAborted) {
                    stderr = data.error?.message || data.message || "Terjadi kesalahan pada runtime agen.";
                }
            } catch (_) {
                if (typeof onProgress === "function") onProgress(line);
            }
        });

        if (child.stderr) {
            child.stderr.on("data", (chunk) => {
                stderr += chunk.toString();
            });
        }

        child.on("close", (code) => {
            clearTimeout(timer);
            if (isTimedOut || isResolved) return;
            if (isManuallyAborted) {
                const cancelErr = new Error("TASK_CANCELLED_BY_USER");
                cancelErr.isCancelled = true;
                return reject(cancelErr);
            }

            const res = (finalResponse || streamedResponse).trim();
            if (!res && code !== 0) {
                return reject(new Error(stderr.trim() || `Agent selesai dengan kode keluar ${code}`));
            }

            finishResolve(res);
        });

        child.on("error", (err) => {
            clearTimeout(timer);
            if (isManuallyAborted || isResolved) return;
            reject(err);
        });
    });

    taskPromise.cancel = () => {
        if (isManuallyAborted) return;
        isManuallyAborted = true;

        if (childProcess && childProcess.pid) {
            try {
                process.kill(-childProcess.pid, "SIGTERM");
            } catch (_) {
                try { childProcess.kill("SIGTERM"); } catch (_) {}
            }
            setTimeout(() => {
                if (childProcess && childProcess.pid) {
                    try {
                        process.kill(-childProcess.pid, "SIGKILL");
                    } catch (_) {
                        try { childProcess.kill("SIGKILL"); } catch (_) {}
                    }
                }
            }, 800);
        }

        if (rejectPromise) {
            const cancelErr = new Error("TASK_CANCELLED_BY_USER");
            cancelErr.isCancelled = true;
            rejectPromise(cancelErr);
        }
    };

    return taskPromise;
}

module.exports = { runAgyTask, formatToolAction };
