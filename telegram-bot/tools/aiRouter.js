/**
 * aiRouter.js - Smart Intent Router for Telegram Agent Bot
 *
 * Mengklasifikasikan pesan secara otomatis antara:
 * 1. Agent Mode (Kerja Berat / Analisis / Coding / DevOps):
 *    - Perintah eksplisit: .agen, /agen, .task, /task, .code, .analisis, .riset
 *    - Intent kerja berat: riset web live, coding/perbaiki bug, modifikasi berkas, eksekusi shell, git, monitoring.
 *    - Karakteristik: Tool loop otonom aktif, live step progress ([01] Menjalankan...), live edit bubble di Telegram.
 * 
 * 2. Fast Mode (Tanya Jawab Kilat):
 *    - Obrolan santai, klarifikasi cepat, definisi, sapaan.
 *    - Karakteristik: Respon cepat, typing indicator kontinu di header chat Telegram.
 */

class AIRouter {
    constructor() {
        this.workPatterns = [
            // 1. Eksekusi Koding / Pembuatan Proyek / Scripting Langsung
            /\b(buatkan|bikin|buat|tuliskan|kembangkan|generate|setup|bangun)\s+(project|projek|proyek|website|web|aplikasi|app|bot|repo|repositori|landing\s+page|portofolio|script|kode|code|program|fitur|fungsi|endpoint|api|backend|frontend)\b/i,
            /\b(edit|modifikasi|ubah|perbaiki|benerin|fix|debug|refactor)\s+(kode|script|code|file|berkas|bug|error|project|projek|proyek|repo|website|web|aplikasi)\b/i,

            // 2. Manipulasi File & Dokumen Nyata
            /\b(buatkan|bikin|buat)\s+(file|berkas|dokumen|pdf|word|excel|csv)\b/i,
            /\b(hapus|rename|pindahkan)\s+(file|folder|direktori)\b/i,

            // 3. Eksekusi Shell / Perubahan Sistem Nyata
            /\b(jalankan|eksekusi)\s+(di\s+terminal|bash|shell|command|perintah)\b/i,
            /\b(deploy|instal|install)\s+(aplikasi|service|paket|package|dependency|library)\b/i,
            /\b(git\s+(commit|push|pull|merge|checkout|clone|rebase))\b/i,

            // 4. Riset Web Otonom Mendalam
            /\b(riset\s+mendalam|investigasi\s+web|scraping\s+web|scrape\s+url)\b/i
        ];
    }

    /**
     * Klasifikasikan intent dari input pengguna
     * @param {string} text Prompt teks
     * @param {string|null} explicitCommand Command eksplisit (agen, ai, fast, dll)
     * @returns {{ mode: 'fast' | 'agen', reason: string, isWork: boolean }}
     */
    classify(text = "", explicitCommand = null) {
        const cleanText = (text || "").trim();
        const lower = cleanText.toLowerCase();

        // 1. Command eksplisit agen
        if (explicitCommand === "agen" || explicitCommand === "task") {
            return { mode: "agen", reason: "explicit_agen_command", isWork: true };
        }

        // 2. Command eksplisit fast / ai
        if (explicitCommand === "fast" || explicitCommand === "ai" || explicitCommand === "chat") {
            return { mode: "fast", reason: "explicit_fast_command", isWork: false };
        }

        // 3. Deteksi pola kerja otonom
        for (const pattern of this.workPatterns) {
            if (pattern.test(lower)) {
                return {
                    mode: "agen",
                    reason: "matched_work_intent",
                    isWork: true
                };
            }
        }

        // 4. Default: Fast Chat
        return {
            mode: "fast",
            reason: "casual_conversation",
            isWork: false
        };
    }
}

module.exports = new AIRouter();
