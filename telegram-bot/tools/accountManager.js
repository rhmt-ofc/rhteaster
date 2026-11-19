const fs = require("fs");
const path = require("path");
const http = require("http");
const { execSync, execFileSync } = require("child_process");
const { Markup } = require("telegraf");
const { escapeHtml } = require("./systemMonitor");

const ACCOUNTS_DIR = path.join("/home/rdev/.gemini/antigravity-cli", "accounts");
const ACTIVE_TOKEN_PATH = path.join("/home/rdev/.gemini/antigravity-cli", "antigravity-oauth-token");
const PROFILES_BASE_DIR = path.join("/home/rdev/.gemini", "profiles");

if (!fs.existsSync(ACCOUNTS_DIR)) {
    fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
}
if (!fs.existsSync(PROFILES_BASE_DIR)) {
    fs.mkdirSync(PROFILES_BASE_DIR, { recursive: true });
}

// Memory mapping untuk per-chat account binding & active account
const chatAccountMap = new Map();
let currentActiveAccountName = null;

function maskEmail(email) {
    if (!email || typeof email !== "string" || !email.includes("@")) return "***";
    const [user, domain] = email.split("@");
    if (user.length <= 3) {
        return `${user.substring(0, 1)}***@${domain}`;
    }
    const start = user.substring(0, 2);
    const end = user.substring(user.length - 2);
    return `${start}***${end}@${domain}`;
}

function getActiveAccountInfo() {
    try {
        if (!fs.existsSync(ACTIVE_TOKEN_PATH)) return null;
        const data = JSON.parse(fs.readFileSync(ACTIVE_TOKEN_PATH, "utf-8"));
        return {
            email: data.id_token_email || "Unknown",
            auth_method: data.auth_method || "consumer"
        };
    } catch (e) {
        return null;
    }
}

function listAccounts() {
    const activeInfo = getActiveAccountInfo();
    const activeEmail = activeInfo ? activeInfo.email : null;

    try {
        const files = fs.readdirSync(ACCOUNTS_DIR).filter(f => f.endsWith(".json"));
        const rawAccounts = [];

        files.forEach((file) => {
            const filePath = path.join(ACCOUNTS_DIR, file);
            try {
                const stat = fs.statSync(filePath);
                const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
                const email = (data.id_token_email || file.replace(".json", "")).trim();
                const name = file.replace(".json", "");
                const isActive = Boolean(activeEmail && (activeEmail.toLowerCase() === email.toLowerCase()));

                rawAccounts.push({
                    name,
                    email,
                    maskedEmail: maskEmail(email),
                    file,
                    filePath,
                    isActive,
                    mtimeMs: stat.mtimeMs
                });
            } catch (err) {}
        });

        // Pass / lewati akun duplikat (akun sama beda nama berdasarkan email token)
        const emailMap = new Map();
        const activeAccName = (currentActiveAccountName || "").toLowerCase();

        for (const acc of rawAccounts) {
            const key = acc.email.toLowerCase();
            if (!emailMap.has(key)) {
                emailMap.set(key, acc);
                continue;
            }

            const existing = emailMap.get(key);

            // Prioritaskan akun yang nama profilnya persis dengan akun aktif saat ini
            if (activeAccName) {
                if (acc.name.toLowerCase() === activeAccName && existing.name.toLowerCase() !== activeAccName) {
                    emailMap.set(key, acc);
                    continue;
                }
                if (existing.name.toLowerCase() === activeAccName && acc.name.toLowerCase() !== activeAccName) {
                    continue;
                }
            }

            // Prioritaskan nama yang ramah pengguna (bukan auto-generated 'akun_...')
            const accIsAuto = /^akun_\d+$/i.test(acc.name);
            const extIsAuto = /^akun_\d+$/i.test(existing.name);
            if (!accIsAuto && extIsAuto) {
                emailMap.set(key, acc);
                continue;
            }
            if (accIsAuto && !extIsAuto) {
                continue;
            }

            // Jika sama-sama kustom, pertahankan nama yang lebih pendek/bersih atau yang sudah ada
            if (acc.name.length < existing.name.length) {
                emailMap.set(key, acc);
            }
        }

        const accounts = Array.from(emailMap.values()).map((acc, idx) => ({
            index: idx + 1,
            name: acc.name,
            email: acc.email,
            maskedEmail: acc.maskedEmail,
            file: acc.file,
            filePath: acc.filePath,
            isActive: acc.isActive
        }));

        return { accounts, activeEmail, activeMaskedEmail: maskEmail(activeEmail) };
    } catch (e) {
        return { accounts: [], activeEmail };
    }
}

function getActiveAccountName() {
    if (currentActiveAccountName) return currentActiveAccountName;
    const info = getActiveAccountInfo();
    if (!info || !info.email) return "default";
    const { accounts } = listAccounts();
    const found = accounts.find(a => a.email.toLowerCase() === info.email.toLowerCase());
    currentActiveAccountName = found ? found.name : "default";
    return currentActiveAccountName;
}

function getAccountForChat(chatId) {
    if (chatId && chatAccountMap.has(chatId)) {
        return chatAccountMap.get(chatId);
    }
    return getActiveAccountName();
}

function setAccountForChat(chatId, accountName) {
    if (chatId && accountName) {
        chatAccountMap.set(chatId, accountName);
    }
}

function ensureAccountProfile(accountName) {
    const cleanName = String(accountName || "default").replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    const profileHome = path.join(PROFILES_BASE_DIR, cleanName);
    const agyCliDir = path.join(profileHome, ".gemini", "antigravity-cli");

    if (!fs.existsSync(agyCliDir)) {
        fs.mkdirSync(agyCliDir, { recursive: true });
    }

    const accountTokenSrc = path.join(ACCOUNTS_DIR, `${cleanName}.json`);
    const profileTokenDest = path.join(agyCliDir, "antigravity-oauth-token");

    // Copy token jika belum ada atau diperbarui
    if (fs.existsSync(accountTokenSrc)) {
        if (!fs.existsSync(profileTokenDest)) {
            fs.copyFileSync(accountTokenSrc, profileTokenDest);
            try { fs.chmodSync(profileTokenDest, 0o600); } catch (_) {}
        }
    } else if (fs.existsSync(ACTIVE_TOKEN_PATH) && !fs.existsSync(profileTokenDest)) {
        fs.copyFileSync(ACTIVE_TOKEN_PATH, profileTokenDest);
        try { fs.chmodSync(profileTokenDest, 0o600); } catch (_) {}
    }

    // Mirror settings.json
    const mainSettings = path.join("/home/rdev/.gemini/antigravity-cli", "settings.json");
    const profileSettings = path.join(agyCliDir, "settings.json");
    if (fs.existsSync(mainSettings) && !fs.existsSync(profileSettings)) {
        try { fs.copyFileSync(mainSettings, profileSettings); } catch (_) {}
    }

    // Mirror capabilities: skills, builtin, bin
    const dirsToLink = ["skills", "builtin", "bin"];
    for (const d of dirsToLink) {
        const srcDir = path.join("/home/rdev/.gemini/antigravity-cli", d);
        const destLink = path.join(agyCliDir, d);
        if (fs.existsSync(srcDir) && !fs.existsSync(destLink)) {
            try {
                fs.symlinkSync(srcDir, destLink, "dir");
            } catch (_) {}
        }
    }

    // Mirror global rules in .gemini/config/rules
    const globalRulesSrc = path.join("/home/rdev/.gemini/config", "rules");
    const profileConfigDir = path.join(profileHome, ".gemini", "config");
    const profileRulesLink = path.join(profileConfigDir, "rules");
    if (fs.existsSync(globalRulesSrc)) {
        try {
            if (!fs.existsSync(profileConfigDir)) {
                fs.mkdirSync(profileConfigDir, { recursive: true });
            }
            if (!fs.existsSync(profileRulesLink)) {
                fs.symlinkSync(globalRulesSrc, profileRulesLink, "dir");
            }
        } catch (_) {}
    }

    return {
        profileHome,
        agyCliDir,
        tokenPath: profileTokenDest,
        accountName: cleanName
    };
}

/**
 * Sinkronkan token OAuth aktif ke VPS 2 Worker agar akun & daftar model selalu selaras.
 */
function syncTokenToVps2(localTokenPath = ACTIVE_TOKEN_PATH) {
    try {
        if (!fs.existsSync(localTokenPath)) return false;
        execFileSync("scp", [
            "-p", "-q",
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=5",
            localTokenPath,
            "vps2:/root/.gemini/antigravity-cli/antigravity-oauth-token"
        ], { timeout: 8000, stdio: "ignore" });
        return true;
    } catch (_) {
        return false;
    }
}

function syncProfileTokenBack(accountName) {
    try {
        const cleanName = String(accountName || "default").replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
        const profileToken = path.join(PROFILES_BASE_DIR, cleanName, ".gemini", "antigravity-cli", "antigravity-oauth-token");
        const accountFile = path.join(ACCOUNTS_DIR, `${cleanName}.json`);
        if (fs.existsSync(profileToken)) {
            fs.copyFileSync(profileToken, accountFile);
            try { fs.chmodSync(accountFile, 0o600); } catch (_) {}
            if (currentActiveAccountName === cleanName) {
                fs.copyFileSync(profileToken, ACTIVE_TOKEN_PATH);
                try { fs.chmodSync(ACTIVE_TOKEN_PATH, 0o600); } catch (_) {}
                syncTokenToVps2(ACTIVE_TOKEN_PATH);
            }
        }
    } catch (_) {}
}

function switchAccount(target, chatId = null) {
    const { accounts } = listAccounts();
    if (!accounts || accounts.length === 0) {
        return { success: false, error: "Belum ada akun tersimpan di daftar." };
    }

    const t = String(target).trim().toLowerCase();
    let selected = accounts.find(a => String(a.index) === t);

    if (!selected) {
        selected = accounts.find(a => 
            a.name.toLowerCase() === t || 
            a.email.toLowerCase().includes(t)
        );
    }

    if (!selected) {
        // Fallback jika target adalah nama file yang dilewati karena duplikat
        const directFile = path.join(ACCOUNTS_DIR, `${t}.json`);
        if (fs.existsSync(directFile)) {
            try {
                const data = JSON.parse(fs.readFileSync(directFile, "utf-8"));
                const email = (data.id_token_email || t).toLowerCase();
                selected = accounts.find(a => a.email.toLowerCase() === email) || {
                    name: t,
                    email: data.id_token_email || t,
                    filePath: directFile
                };
            } catch (_) {}
        }
    }

    if (!selected) {
        return { success: false, error: `Akun "${target}" tidak ditemukan.` };
    }

    try {
        currentActiveAccountName = selected.name;
        if (chatId) {
            chatAccountMap.set(chatId, selected.name);
        }

        // Siapkan profile terisolasi untuk akun ini
        ensureAccountProfile(selected.name);

        // Update fallback global token tanpa mengganggu proses lain
        fs.copyFileSync(selected.filePath, ACTIVE_TOKEN_PATH);
        try { fs.chmodSync(ACTIVE_TOKEN_PATH, 0o600); } catch (_) {}
        syncTokenToVps2(ACTIVE_TOKEN_PATH);

        // Sinkronisasi & validasi active model agar kompatibel dengan akun baru
        try {
            const configPath = path.join(__dirname, "../model_config.json");
            if (fs.existsSync(configPath)) {
                const saved = JSON.parse(fs.readFileSync(configPath, "utf-8"));
                const currentModel = saved?.activeModel || "";
                const supported = getAvailableModels(selected.name);
                const isSupported = supported.some(m => m.id === currentModel);
                if (!isSupported && supported.length > 0) {
                    const fallback = supported.find(m => m.id === "gemini-3.8-flash-high")?.id ||
                                     supported.find(m => m.id === "gemini-3.8-flash-medium")?.id ||
                                     supported[0]?.id || "gemini-3.8-flash-medium";
                    fs.writeFileSync(configPath, JSON.stringify({ activeModel: fallback }, null, 2));
                }
            }
        } catch (_) {}

        return { success: true, account: selected };
    } catch (e) {
        return { success: false, error: `Gagal switch akun: ${e.message}` };
    }
}

function autoSwitchNext() {
    const { accounts, activeEmail } = listAccounts();
    if (accounts.length < 2) {
        return { switched: false, reason: "Hanya ada 1 akun terdaftar, tidak bisa auto-switch." };
    }

    const normalizedActive = (activeEmail || "").toLowerCase();
    const currentIndex = accounts.findIndex(a => a.isActive || (normalizedActive && a.email.toLowerCase() === normalizedActive));

    // Cari akun berikutnya yang memiliki email berbeda (pass akun duplikat)
    let nextAccount = null;
    for (let i = 1; i <= accounts.length; i++) {
        const candidateIndex = (currentIndex + i) % accounts.length;
        const candidate = accounts[candidateIndex];
        if (candidate && (!normalizedActive || candidate.email.toLowerCase() !== normalizedActive)) {
            nextAccount = candidate;
            break;
        }
    }

    if (!nextAccount) {
        return { switched: false, reason: "Tidak ada akun alternatif lain yang berbeda." };
    }

    const res = switchAccount(nextAccount.name);
    if (res.success) {
        return {
            switched: true,
            from: currentIndex !== -1 ? accounts[currentIndex] : { email: activeEmail || "Unknown" },
            to: nextAccount
        };
    } else {
        return { switched: false, reason: res.error };
    }
}

function saveCurrentAs(name) {
    if (!fs.existsSync(ACTIVE_TOKEN_PATH)) {
        return { success: false, error: "Token aktif tidak ditemukan." };
    }

    const cleanName = name.replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    const dest = path.join(ACCOUNTS_DIR, `${cleanName}.json`);

    try {
        fs.copyFileSync(ACTIVE_TOKEN_PATH, dest);
        try { fs.chmodSync(dest, 0o600); } catch (_) {}
        return { success: true, file: `${cleanName}.json` };
    } catch (e) {
        return { success: false, error: e.message };
    }
}

function addAccountFromJson(name, rawContent) {
    if (!name || typeof name !== "string") {
        return { success: false, error: "Nama profil akun tidak boleh kosong." };
    }

    const cleanName = name.replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    if (!cleanName) {
        return { success: false, error: "Nama profil tidak valid. Gunakan huruf/angka (contoh: akun3, cadangan_gemini)." };
    }

    let parsed = null;
    if (typeof rawContent === "object" && rawContent !== null) {
        parsed = rawContent;
    } else if (typeof rawContent === "string") {
        try {
            parsed = JSON.parse(rawContent.trim());
        } catch (e) {
            const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                try {
                    parsed = JSON.parse(jsonMatch[0]);
                } catch (e2) {}
            }
        }
    }

    if (!parsed || typeof parsed !== "object") {
        return {
            success: false,
            error: "Format token tidak valid. Pastikan data yang dikirim adalah format JSON token Antigravity yang sah."
        };
    }

    let tokenData = {};
    if (parsed.token && typeof parsed.token === "object") {
        tokenData = parsed;
    } else if (parsed.access_token || parsed.refresh_token) {
        tokenData = {
            auth_method: parsed.auth_method || "consumer",
            id_token_email: parsed.id_token_email || parsed.email || "Unknown",
            token: {
                access_token: parsed.access_token || "",
                token_type: parsed.token_type || "Bearer",
                refresh_token: parsed.refresh_token || "",
                expiry: parsed.expiry || new Date(Date.now() + 3600000).toISOString(),
                expires_in: parsed.expires_in || 3599
            }
        };
    } else {
        return {
            success: false,
            error: "Struktur token tidak lengkap. Token wajib memiliki field 'access_token' atau 'refresh_token'."
        };
    }

    const email = tokenData.id_token_email || "Unknown";
    const dest = path.join(ACCOUNTS_DIR, `${cleanName}.json`);

    try {
        fs.writeFileSync(dest, JSON.stringify(tokenData, null, 2), "utf-8");
        try { fs.chmodSync(dest, 0o600); } catch (_) {}
        return {
            success: true,
            name: cleanName,
            email,
            maskedEmail: maskEmail(email),
            file: `${cleanName}.json`
        };
    } catch (e) {
        return { success: false, error: `Gagal menyimpan file akun: ${e.message}` };
    }
}

function deleteAccount(target) {
    const { accounts } = listAccounts();
    if (!accounts || accounts.length === 0) {
        return { success: false, error: "Belum ada akun tersimpan di daftar." };
    }

    const t = String(target).trim().toLowerCase();
    let selected = accounts.find(a => String(a.index) === t);

    if (!selected) {
        selected = accounts.find(a => 
            a.name.toLowerCase() === t || 
            a.email.toLowerCase().includes(t)
        );
    }

    if (!selected) {
        // Fallback jika target adalah nama file yang dilewati karena duplikat
        const directFile = path.join(ACCOUNTS_DIR, `${t}.json`);
        if (fs.existsSync(directFile)) {
            try {
                const data = JSON.parse(fs.readFileSync(directFile, "utf-8"));
                const email = (data.id_token_email || t).toLowerCase();
                selected = accounts.find(a => a.email.toLowerCase() === email) || {
                    name: t,
                    email: data.id_token_email || t,
                    filePath: directFile
                };
            } catch (_) {}
        }
    }

    if (!selected) {
        return { success: false, error: `Akun "${target}" tidak ditemukan.` };
    }

    if (selected.isActive) {
        return {
            success: false,
            error: `Akun "${selected.name}" sedang berstatus AKTIF. Silakan switch ke akun lain terlebih dahulu sebelum menghapus akun ini.`
        };
    }

    try {
        if (fs.existsSync(selected.filePath)) {
            fs.unlinkSync(selected.filePath);
        }
        return { success: true, account: selected };
    } catch (e) {
        return { success: false, error: `Gagal menghapus akun: ${e.message}` };
    }
}

const GOOGLE_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const GOOGLE_CLIENT_SECRET = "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";
const OAUTH_REDIRECT_PORT = 54321;
const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_REDIRECT_PORT}/auth/callback`;

// Sesi login aktif (profileName -> { state, createdAt })
const pendingLogins = new Map();

function generateLoginUrl(profileName) {
    const cleanName = (profileName || `akun_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    const state = Math.random().toString(36).substring(2, 15);
    pendingLogins.set(state, { profileName: cleanName, createdAt: Date.now() });

    // Bersihkan sesi pending lama (> 15 menit)
    for (const [st, item] of pendingLogins.entries()) {
        if (Date.now() - item.createdAt > 15 * 60 * 1000) pendingLogins.delete(st);
    }

    const scope = encodeURIComponent("openid email profile https://www.googleapis.com/auth/cloud-platform");
    const redirect = encodeURIComponent(OAUTH_REDIRECT_URI);
    const authUrl = `https://accounts.google.com/o/oauth2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${redirect}&response_type=code&scope=${scope}&access_type=offline&prompt=consent&state=${state}`;

    return {
        authUrl,
        profileName: cleanName,
        redirectUri: OAUTH_REDIRECT_URI
    };
}

function exchangeCodeForToken(codeOrUrl, profileName) {
    return new Promise(async (resolve) => {
        let authCode = String(codeOrUrl || "").trim();

        // Jika input berupa full URL callback redirect
        if (authCode.includes("code=")) {
            try {
                const u = new URL(authCode.startsWith("http") ? authCode : `http://localhost/${authCode}`);
                authCode = u.searchParams.get("code") || authCode;
            } catch (e) {
                const match = authCode.match(/[?&]code=([^&]+)/);
                if (match) authCode = decodeURIComponent(match[1]);
            }
        }

        if (!authCode) {
            return resolve({ success: false, error: "Kode otorisasi tidak ditemukan." });
        }

        const https = require("https");
        const postData = new URLSearchParams({
            code: authCode,
            client_id: GOOGLE_CLIENT_ID,
            client_secret: GOOGLE_CLIENT_SECRET,
            redirect_uri: OAUTH_REDIRECT_URI,
            grant_type: "authorization_code"
        }).toString();

        const req = https.request("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Content-Length": Buffer.byteLength(postData)
            }
        }, (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", async () => {
                try {
                    const tokenResp = JSON.parse(data);
                    if (tokenResp.error) {
                        return resolve({
                            success: false,
                            error: `Google OAuth Error: ${tokenResp.error_description || tokenResp.error}`
                        });
                    }

                    // Ambil email akun via UserInfo API
                    let userEmail = "Unknown";
                    if (tokenResp.access_token) {
                        userEmail = await fetchUserEmail(tokenResp.access_token).catch(() => "Unknown");
                    }

                    const targetName = (profileName || `akun_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
                    const fullTokenObj = {
                        auth_method: "consumer",
                        id_token_email: userEmail,
                        token: {
                            access_token: tokenResp.access_token,
                            token_type: tokenResp.token_type || "Bearer",
                            refresh_token: tokenResp.refresh_token || "",
                            expiry: new Date(Date.now() + (tokenResp.expires_in || 3600) * 1000).toISOString(),
                            expires_in: tokenResp.expires_in || 3599
                        }
                    };

                    const saveRes = addAccountFromJson(targetName, fullTokenObj);
                    if (!saveRes.success) {
                        return resolve(saveRes);
                    }

                    // Otomatis aktifkan akun yang baru ditambahkan
                    switchAccount(targetName);

                    resolve({
                        success: true,
                        name: targetName,
                        email: userEmail,
                        maskedEmail: maskEmail(userEmail),
                        file: `${targetName}.json`
                    });
                } catch (err) {
                    resolve({ success: false, error: `Gagal memproses response token: ${err.message}` });
                }
            });
        });

        req.on("error", (e) => resolve({ success: false, error: `Koneksi ke Google gagal: ${e.message}` }));
        req.write(postData);
        req.end();
    });
}

function fetchUserEmail(accessToken) {
    return new Promise((resolve) => {
        const https = require("https");
        https.get("https://www.googleapis.com/oauth2/v2/userinfo", {
            headers: { "Authorization": `Bearer ${accessToken}` }
        }, (res) => {
            let d = "";
            res.on("data", c => d += c);
            res.on("end", () => {
                try {
                    const j = JSON.parse(d);
                    resolve(j.email || "Unknown");
                } catch (e) {
                    resolve("Unknown");
                }
            });
        }).on("error", () => resolve("Unknown"));
    });
}

function formatQuotaTime(isoStr) {
    if (!isoStr) return "";
    try {
        const d = new Date(isoStr);
        if (isNaN(d.getTime())) return isoStr;
        const pad = n => String(n).padStart(2, "0");
        const y = d.getUTCFullYear();
        const m = pad(d.getUTCMonth() + 1);
        const day = pad(d.getUTCDate());
        const h = pad(d.getUTCHours());
        const min = pad(d.getUTCMinutes());
        const s = pad(d.getUTCSeconds());
        return `${y}-${m}-${day} ${h}:${min}:${s}`;
    } catch (_) {
        return isoStr;
    }
}

async function getQuotaSummary(accountName = null) {
    const cleanName = accountName ? String(accountName).trim() : getActiveAccountName();
    const profile = ensureAccountProfile(cleanName);

    let groups = null;

    // Fast-path: coba dari language server yang sedang aktif jika env tersedia
    if (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) {
        const [host, port] = process.env.ANTIGRAVITY_LS_ADDRESS.split(":");
        try {
            groups = await new Promise((resolve, reject) => {
                const req = http.request({
                    hostname: host,
                    port: Number(port),
                    path: "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary",
                    method: "POST",
                    headers: {
                        "Accept": "application/json",
                        "Content-Type": "application/json",
                        "Connect-Protocol-Version": "1",
                        "X-Codeium-Csrf-Token": process.env.ANTIGRAVITY_CSRF_TOKEN || ""
                    },
                    timeout: 2500
                }, (res) => {
                    let data = "";
                    res.on("data", c => data += c);
                    res.on("end", () => {
                        try {
                            const parsed = JSON.parse(data);
                            resolve(parsed?.response?.groups || null);
                        } catch (e) {
                            reject(e);
                        }
                    });
                });
                req.on("error", reject);
                req.on("timeout", () => { req.destroy(); reject(new Error("Timeout")); });
                req.write(JSON.stringify({ metadata: { ideName: "antigravity", extensionName: "antigravity", locale: "en" } }));
                req.end();
            });
        } catch (_) {}
    }

    // Fallback: panggil agy CLI dengan HOME profile terisolasi
    if (!groups || groups.length === 0) {
        try {
            const stdout = execSync(`/home/rdev/.local/bin/agy -p "/usage" --output-format json`, {
                env: {
                    ...process.env,
                    HOME: profile.profileHome,
                    PATH: `/home/rdev/.local/bin:${process.env.PATH}`
                },
                timeout: 18000
            }).toString();
            const parsed = JSON.parse(stdout);
            groups = parsed?.command?.data?.groups || [];
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    let geminiWeekly = null, gemini5h = null;
    let claudeWeekly = null, claude5h = null;

    for (const g of groups) {
        const gName = (g.name || g.displayName || "").toLowerCase();
        for (const b of (g.buckets || [])) {
            const window = (b.window || "").toLowerCase();
            const frac = b.remaining_fraction !== undefined ? b.remaining_fraction : b.remainingFraction;
            const pct = frac !== undefined ? Math.round(frac * 100) + "%" : (b.disabled ? "0%" : "100%");
            const reset = formatQuotaTime(b.reset_time || b.resetTime);
            const entry = { pct, reset, disabled: Boolean(b.disabled) };

            if (gName.includes("gemini")) {
                if (window === "weekly") geminiWeekly = entry;
                else if (window === "5h" || window.includes("5")) gemini5h = entry;
            } else if (gName.includes("claude") || gName.includes("gpt") || gName.includes("3p")) {
                if (window === "weekly") claudeWeekly = entry;
                else if (window === "5h" || window.includes("5")) claude5h = entry;
            }
        }
    }

    let text = `*KUOTA & TOKEN AGY*\n\n`;
    if (geminiWeekly) text += `• *Gemini [Weekly]:* ${geminiWeekly.pct} _(reset: ${geminiWeekly.reset})_\n`;
    if (gemini5h) text += `• *Gemini [Five Hour]:* ${gemini5h.pct} _(reset: ${gemini5h.reset})_\n`;
    if (claudeWeekly) text += `• *Claude and GPT [Weekly]:* ${claudeWeekly.pct} _(reset: ${claudeWeekly.reset})_\n`;
    if (claude5h) {
        if (claude5h.disabled) {
            text += `• *Claude and GPT [Five Hour]:* _(Limit mingguan habis / nonaktif)_\n`;
        } else {
            text += `• *Claude and GPT [Five Hour]:* ${claude5h.pct} _(reset: ${claude5h.reset})_\n`;
        }
    }

    return {
        success: true,
        account: cleanName,
        text: text.trim(),
        details: { geminiWeekly, gemini5h, claudeWeekly, claude5h }
    };
}

const modelCache = new Map();

/**
 * Mengambil daftar model yang didukung secara spesifik oleh akun tertentu.
 * Menghindari model error jika akun tidak memiliki akses ke tier model tertentu (seperti Argon / Claude 5.5).
 */
function getAvailableModels(accountName) {
    const cleanName = String(accountName || getActiveAccountName() || "default").replace(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
    
    // Check cache (TTL 5 menit)
    const cached = modelCache.get(cleanName);
    if (cached && (Date.now() - cached.timestamp < 5 * 60 * 1000)) {
        return cached.models;
    }

    const profile = ensureAccountProfile(cleanName);
    let models = [];

    try {
        const stdout = execSync("/home/rdev/.local/bin/agy models", {
            env: { ...process.env, HOME: profile.profileHome },
            timeout: 5000,
            stdio: ["ignore", "pipe", "ignore"]
        }).toString();

        let num = 1;
        stdout.split("\n").forEach(line => {
            const clean = line.trim();
            if (!clean || clean.includes("Fetching available models")) return;
            const parts = clean.split("\t");
            if (parts.length >= 2) {
                const id = parts[0].trim();
                const name = parts[1].trim();
                models.push({ num: String(num++), id, name });
            }
        });
    } catch (e) {}

    if (!models || models.length === 0) {
        // Fallback jika pemanggilan CLI gagal / timeout
        const isArgonSupported = cleanName.includes("rai") || cleanName.includes("1793790009666");
        if (isArgonSupported) {
            models = [
                { num: "1", id: "gemini-4-argon-medium", name: "Gemini 4 Argon (Medium)" },
                { num: "2", id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)" },
                { num: "3", id: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)" },
                { num: "4", id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
                { num: "5", id: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
                { num: "6", id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
                { num: "7", id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
                { num: "8", id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
                { num: "9", id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
                { num: "10", id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
                { num: "11", id: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
                { num: "12", id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
                { num: "13", id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" }
            ];
        } else {
            models = [
                { num: "1", id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
                { num: "2", id: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
                { num: "3", id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
                { num: "4", id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" },
                { num: "5", id: "claude-opus-4-6-thinking", name: "Claude Opus 4.6 (Thinking)" },
                { num: "6", id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" }
            ];
        }
    }

    modelCache.set(cleanName, { timestamp: Date.now(), models });
    return models;
}

function renderSwitchMessage() {
    const info = getActiveAccountInfo();
    const activeName = getActiveAccountName();
    const maskedEmail = info && info.email ? maskEmail(info.email) : "Unknown";
    const { accounts } = listAccounts();

    const text = (
        `<b>MANAJEMEN AKUN AGY</b>\n\n` +
        `<blockquote>` +
        `Akun Aktif : <code>${escapeHtml(activeName)}</code>\n` +
        `Email Token : <code>${escapeHtml(maskedEmail)}</code>` +
        `</blockquote>\n\n` +
        `Pilih profil akun di bawah untuk berganti:`
    );

    const rows = [];
    let currentRow = [];
    accounts.forEach(acc => {
        const isCurrent = acc.name.toLowerCase() === activeName.toLowerCase() || (acc.isActive);
        const label = isCurrent ? `✓ ${acc.name}` : acc.name;
        currentRow.push(Markup.button.callback(label, `switch_acc:${acc.name}`));
        if (currentRow.length === 2) {
            rows.push(currentRow);
            currentRow = [];
        }
    });
    if (currentRow.length > 0) rows.push(currentRow);

    // Tombol Navigasi Cepat ke Model AI & Menu Utama
    rows.push([
        Markup.button.callback("Model AI", "btn_open_model"),
        Markup.button.callback("« Menu Utama", "btn_open_menu")
    ]);

    return {
        text,
        keyboard: Markup.inlineKeyboard(rows)
    };
}

module.exports = {
    maskEmail,
    listAccounts,
    switchAccount,
    autoSwitchNext,
    saveCurrentAs,
    addAccountFromJson,
    deleteAccount,
    generateLoginUrl,
    exchangeCodeForToken,
    getActiveAccountInfo,
    getActiveAccountName,
    getAccountForChat,
    setAccountForChat,
    ensureAccountProfile,
    syncProfileTokenBack,
    syncTokenToVps2,
    getQuotaSummary,
    getAvailableModels,
    renderSwitchMessage,
    ACCOUNTS_DIR,
    ACTIVE_TOKEN_PATH,
    PROFILES_BASE_DIR
};
