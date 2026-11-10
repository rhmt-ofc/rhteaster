const fs = require("fs");
const path = require("path");
const { Markup } = require("telegraf");
const { escapeHtml } = require("./systemMonitor");

const CONFIG_FILE = path.join(__dirname, "../model_config.json");

const MODEL_FAMILIES = [
    {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        desc: "Cepat, efisien & stabil",
        models: [
            { id: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)", desc: "Penalaran tinggi" },
            { id: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)", desc: "Seimbang (Default)" },
            { id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)", desc: "Respon super cepat" }
        ]
    },
    {
        id: "gemini-4-argon",
        name: "Gemini 4 Argon",
        desc: "Generasi baru Google AI",
        models: [
            { id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)", desc: "Penalaran maksimal" },
            { id: "gemini-4-argon-medium", name: "Gemini 4 Argon (Medium)", desc: "Seimbang & presisi" },
            { id: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)", desc: "Respon cepat" }
        ]
    },
    {
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        desc: "Spesialis coding & bedah sistem",
        models: [
            { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", desc: "Penalaran & coding maksimal" },
            { id: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)", desc: "Coding & bedah sistem" },
            { id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)", desc: "Coding cepat & ringan" }
        ]
    },
    {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        desc: "Logika penalaran kompleks",
        models: [
            { id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)", desc: "Penalaran logika terdalam" },
            { id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)", desc: "Tugas logika kompleks" },
            { id: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)", desc: "Logika cepat & responsif" }
        ]
    },
    {
        id: "gpt-oss",
        name: "GPT-OSS 120B",
        desc: "Model open-weights serbaguna",
        models: [
            { id: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)", desc: "Model open-weights" }
        ]
    }
];

const AVAILABLE_MODELS = MODEL_FAMILIES.flatMap(fam => fam.models);

let activeModelId = "gemini-3.8-flash-high";

// Baca konfigurasi yang tersimpan jika ada
try {
    if (fs.existsSync(CONFIG_FILE)) {
        const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
        if (saved && saved.activeModel) {
            activeModelId = saved.activeModel;
        }
    }
} catch (_) {}

function getActiveModel() {
    return activeModelId;
}

function setActiveModel(modelId) {
    const raw = String(modelId || "").trim();
    if (!raw) return activeModelId;

    // 1. Direct exact match ID
    let found = AVAILABLE_MODELS.find(m => m.id.toLowerCase() === raw.toLowerCase());

    // 2. Token match (setiap kata input cocok dengan ID / Name)
    if (!found) {
        const tokens = raw.toLowerCase().split(/[\s_-]+/).filter(Boolean);
        found = AVAILABLE_MODELS.find(m => {
            const target = `${m.id} ${m.name}`.toLowerCase();
            return tokens.every(tok => target.includes(tok));
        });
    }

    if (!found) {
        activeModelId = raw;
    } else {
        activeModelId = found.id;
    }

    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify({ activeModel: activeModelId }, null, 2));
    } catch (_) {}

    return activeModelId;
}

function getActiveModelObj() {
    const found = AVAILABLE_MODELS.find(m => m.id === activeModelId);
    return found || { id: activeModelId, name: activeModelId, desc: "Kustom" };
}

/**
 * Render Menu Utama: Pemilihan Rumpun/Kategori Model (Argon, Flash, Claude Sonnet, dll)
 */
function renderModelMessage() {
    const current = getActiveModelObj();
    const text = (
        `<b>MODEL ENGINE AI</b>\n\n` +
        `<blockquote>` +
        `Model Aktif : <code>${escapeHtml(current.id)}</code>\n` +
        `Deskripsi   : ${escapeHtml(current.name)} (${escapeHtml(current.desc)})` +
        `</blockquote>\n\n` +
        `Pilih rumpun model AI di bawah untuk melihat varian tier:`
    );

    const keyboardRows = MODEL_FAMILIES.map(fam => {
        const isCurrentFamily = fam.models.some(m => m.id === activeModelId);
        const label = isCurrentFamily ? `✓ ${fam.name}` : fam.name;
        return [Markup.button.callback(label, `fam_model:${fam.id}`)];
    });

    return {
        text,
        keyboard: Markup.inlineKeyboard(keyboardRows)
    };
}

/**
 * Render Sub-menu: Pemilihan Varian / Tier Model dalam satu Rumpun + Tombol Back
 */
function renderFamilyTiersMessage(familyId) {
    const fam = MODEL_FAMILIES.find(f => f.id === familyId);
    if (!fam) return renderModelMessage();

    const current = getActiveModelObj();
    const text = (
        `<b>MODEL ENGINE AI — ${escapeHtml(fam.name.toUpperCase())}</b>\n\n` +
        `<blockquote>` +
        `Model Aktif : <code>${escapeHtml(current.id)}</code>\n` +
        `Deskripsi   : ${escapeHtml(current.name)} (${escapeHtml(current.desc)})` +
        `</blockquote>\n\n` +
        `Pilih varian / tier <b>${escapeHtml(fam.name)}</b>:`
    );

    const keyboardRows = fam.models.map(m => {
        const isCurrent = m.id === activeModelId;
        const label = isCurrent ? `✓ ${m.name}` : m.name;
        return [Markup.button.callback(label, `set_model:${m.id}:${fam.id}`)];
    });

    // Tombol Navigasi Kembali
    keyboardRows.push([Markup.button.callback("« Kembali ke Rumpun Model", "back_to_families")]);

    return {
        text,
        keyboard: Markup.inlineKeyboard(keyboardRows)
    };
}

module.exports = {
    AVAILABLE_MODELS,
    MODEL_FAMILIES,
    getActiveModel,
    setActiveModel,
    getActiveModelObj,
    renderModelMessage,
    renderFamilyTiersMessage
};
