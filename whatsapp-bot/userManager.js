const fs = require("fs");
const path = require("path");
const config = require("./config");

const USERS_FILE = path.join(__dirname, "data", "users.json");
const SETTINGS_FILE = path.join(__dirname, "data", "bot_settings.json");

function isPublicMode() {
    try {
        if (fs.existsSync(SETTINGS_FILE)) {
            const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
            if (typeof data.isPrivateMode === "boolean") {
                return !data.isPrivateMode;
            }
        }
    } catch (_) {}
    return true;
}

function loadUsers() {
    try {
        if (!fs.existsSync(USERS_FILE)) {
            fs.writeFileSync(USERS_FILE, JSON.stringify({}, null, 2));
            return {};
        }
        return JSON.parse(fs.readFileSync(USERS_FILE, "utf-8"));
    } catch (e) {
        return {};
    }
}

function saveUsers(users) {
    try {
        fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
    } catch (e) {
        console.error("[DB ERROR] Gagal menyimpan user:", e);
    }
}

function resolveMappedJid(cleanJid) {
    if (!cleanJid) return null;
    try {
        // Cek jika JID adalah LID -> cari phone number
        const revFile = path.join(__dirname, "session_auth", `lid-mapping-${cleanJid}_reverse.json`);
        if (fs.existsSync(revFile)) {
            const val = JSON.parse(fs.readFileSync(revFile, "utf-8"));
            return (val || "").replace(/[^0-9]/g, "");
        }
        // Cek jika JID adalah phone number -> cari LID
        const dirFile = path.join(__dirname, "session_auth", `lid-mapping-${cleanJid}.json`);
        if (fs.existsSync(dirFile)) {
            const val = JSON.parse(fs.readFileSync(dirFile, "utf-8"));
            return (val || "").replace(/[^0-9]/g, "");
        }
    } catch (_) {}
    return null;
}

function getUser(jid) {
    if (!jid) return null;
    const cleanJid = jid.replace(/[^0-9]/g, "");
    const users = loadUsers();
    if (users[cleanJid]) return users[cleanJid];

    // Cek mapping LID <-> Phone Number
    const mapped = resolveMappedJid(cleanJid);
    if (mapped && users[mapped]) {
        return users[mapped];
    }

    return null;
}

function registerUser(jid, name) {
    const cleanJid = jid.replace(/[^0-9]/g, "");
    const users = loadUsers();
    users[cleanJid] = {
        name: name.trim(),
        registeredAt: new Date().toISOString(),
        role: "guest"
    };
    saveUsers(users);
    return users[cleanJid];
}

/**
 * Normalisasi nama fitur & alias
 */
function normalizeFeatureName(feature) {
    const feat = (feature || "").toLowerCase().trim();
    if (feat === "swhd" || feat === "hdstatus" || feat === "clearstatus" || feat === "purestatus") {
        return "swhd";
    }
    return feat;
}

/**
 * Cek apakah user memiliki izin mengakses fitur tertentu
 */
function canUserAccess(jid, feature) {
    if (!jid) return false;
    const cleanJid = jid.replace(/[^0-9]/g, "");
    const adminNumClean = (config.adminNumber || "").replace(/[^0-9]/g, "");
    const adminNumNo62 = adminNumClean.replace(/^62/, "");
    const adminLidClean = (config.adminLid || "").replace(/[^0-9]/g, "");

    // Owner selalu memiliki akses penuh
    if (
        (cleanJid && (cleanJid === adminNumClean || cleanJid.endsWith(adminNumNo62))) ||
        (adminLidClean && (cleanJid.includes(adminLidClean) || cleanJid === adminLidClean))
    ) {
        return true;
    }

    const normFeature = normalizeFeatureName(feature);
    const user = getUser(cleanJid);

    if (user) {
        if (user.role === "admin" || user.role === "owner") return true;
        if (Array.isArray(user.allowedFeatures)) {
            const hasFeat = user.allowedFeatures.some(f => normalizeFeatureName(f) === normFeature);
            if (hasFeat) return true;
        }
    }

    return false;
}

/**
 * Beri izin akses fitur kepada user berdasarkan nomor, LID, atau nama user
 */
function grantFeatureAccess(identifier, feature) {
    const normFeature = normalizeFeatureName(feature);
    const users = loadUsers();
    const searchClean = (identifier || "").trim().toLowerCase();
    const numOnly = searchClean.replace(/[^0-9]/g, "");
    const mappedNum = numOnly ? resolveMappedJid(numOnly) : null;

    let targetKeys = [];

    // Cari kecocokan key atau nama
    for (const [key, val] of Object.entries(users)) {
        const uName = (val.name || "").toLowerCase().replace(/[\s_.-]/g, "");
        const searchWithoutSpace = searchClean.replace(/[\s_.-]/g, "");

        if (
            (numOnly && key === numOnly) ||
            (mappedNum && key === mappedNum) ||
            uName === searchWithoutSpace ||
            uName.includes(searchWithoutSpace) ||
            searchWithoutSpace.includes(uName)
        ) {
            targetKeys.push(key);
        }
    }

    // Jika tidak ditemukan dan input adalah angka, daftarkan baru
    if (targetKeys.length === 0 && numOnly.length >= 8) {
        users[numOnly] = {
            name: identifier,
            registeredAt: new Date().toISOString(),
            role: "guest",
            allowedFeatures: [normFeature]
        };
        targetKeys.push(numOnly);
    } else if (targetKeys.length === 0) {
        return { success: false, message: `Pengguna '${identifier}' tidak ditemukan di database pengguna.` };
    }

    // Tambahkan fitur ke semua entri yang cocok
    for (const key of targetKeys) {
        if (!Array.isArray(users[key].allowedFeatures)) {
            users[key].allowedFeatures = [];
        }
        if (!users[key].allowedFeatures.includes(normFeature)) {
            users[key].allowedFeatures.push(normFeature);
        }
    }

    // Jika ada mapped reverse, sinkronkan juga
    if (numOnly) {
        const rev = resolveMappedJid(numOnly);
        if (rev && users[rev]) {
            if (!Array.isArray(users[rev].allowedFeatures)) users[rev].allowedFeatures = [];
            if (!users[rev].allowedFeatures.includes(normFeature)) {
                users[rev].allowedFeatures.push(normFeature);
            }
        }
    }

    saveUsers(users);
    const updatedUsers = targetKeys.map(k => ({ key: k, user: users[k] }));
    return { success: true, updated: updatedUsers };
}

/**
 * Cabut izin akses fitur
 */
function revokeFeatureAccess(identifier, feature) {
    const normFeature = normalizeFeatureName(feature);
    const users = loadUsers();
    const searchClean = (identifier || "").trim().toLowerCase();
    const numOnly = searchClean.replace(/[^0-9]/g, "");
    const mappedNum = numOnly ? resolveMappedJid(numOnly) : null;

    let targetKeys = [];

    for (const [key, val] of Object.entries(users)) {
        const uName = (val.name || "").toLowerCase().replace(/[\s_.-]/g, "");
        const searchWithoutSpace = searchClean.replace(/[\s_.-]/g, "");

        if (
            (numOnly && key === numOnly) ||
            (mappedNum && key === mappedNum) ||
            uName === searchWithoutSpace ||
            uName.includes(searchWithoutSpace) ||
            searchWithoutSpace.includes(uName)
        ) {
            targetKeys.push(key);
        }
    }

    if (targetKeys.length === 0) {
        return { success: false, message: `Pengguna '${identifier}' tidak ditemukan.` };
    }

    for (const key of targetKeys) {
        if (Array.isArray(users[key].allowedFeatures)) {
            users[key].allowedFeatures = users[key].allowedFeatures.filter(f => normalizeFeatureName(f) !== normFeature);
        }
    }

    saveUsers(users);
    return { success: true, updatedKeys: targetKeys };
}

/**
 * Daftar semua pengguna yang memiliki izin khusus
 */
function listFeatureUsers() {
    const users = loadUsers();
    const results = [];
    for (const [key, val] of Object.entries(users)) {
        if (Array.isArray(val.allowedFeatures) && val.allowedFeatures.length > 0) {
            results.push({
                jid: key,
                name: val.name || "Unknown",
                allowedFeatures: val.allowedFeatures,
                role: val.role || "guest"
            });
        }
    }
    return results;
}

module.exports = {
    loadUsers,
    saveUsers,
    getUser,
    registerUser,
    isPublicMode,
    canUserAccess,
    grantFeatureAccess,
    revokeFeatureAccess,
    listFeatureUsers,
    normalizeFeatureName
};
