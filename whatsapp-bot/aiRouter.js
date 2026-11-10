/**
 * aiRouter.js - Smart Intent Router for WhatsApp Agent Bot
 * 
 * Memisahkan secara cerdas antara:
 * 1. Fast Path (Mode Cepat):
 *    - Obrolan santai, tanya jawab umum, sapaan, curhat, klarifikasi, definisi, dsb.
 *    - Membaca/ekstraksi teks gambar (OCR), penjelasan visual sederhana (foto bukti, suasana, struk).
 *    - Karakteristik: Respon super cepat (tanpa bubble status berulang-ulang, effort low, latency minim).
 * 
 * 2. Agent Path (Mode Analisis & DevOps Super-Admin):
 *    - Perintah eksplisit: .agen, .task, .code, .analisis, .riset
 *    - Intent kerja berat: riset web live, coding/perbaiki bug, modifikasi file, eksekusi shell VPS, git, generate dokumen/PDF.
 *    - Karakteristik: Tool loop otonom aktif, live step progress ([01] Menjalankan...), wewenang sistem penuh.
 */

class AIRouter {
    constructor() {
        // Keyword regex untuk mendeteksi intent kerja berat / analisis
        this.workPatterns = [
            // 1. Riset & Browsing Web Mendalam
            /\b(riset|research|analisis|analisa|browsing|search\s+web|cari\s+(di\s+web|info|berita|artikel|referensi|sumber)|investigasi|pelajari\s+mendalam|cek\s+web|buka\s+link|scrape|scraping)\b/i,

            // 2. Koding & Pemrograman
            /\b(koding|coding|buatkan\s+script|bikin\s+script|buat\s+script|bikin\s+kode|buatkan\s+kode|edit\s+kode|perbaiki|benerin|fix|debug|refactor|pull\s+request|git\s+|merge|branch|commit|push)\b/i,

            // 3. File & Dokumen Generasi
            /\b(buatkan\s+file|bikin\s+file|buat\s+file|edit\s+file|hapus\s+file|buatkan\s+dokumen|bikin\s+dokumen|buat\s+dokumen|buatkan\s+pdf|bikin\s+pdf|buat\s+pdf|export|simpan\s+ke\s+(file|txt|doc|pdf|json|csv)|buatkan\s+laporan|bikin\s+laporan|buat\s+laporan)\b/i,

            // 4. VPS, Server, DevOps & Shell Command
            /\b(terminal|bash|shell|jalankan\s+command|eksekusi|install|setup|deploy|docker|pm2|systemctl|service|nginx|apache|crontab|cronjob|database|mysql|postgres|sqlite|backup)\b/i,

            // 5. Projek & Multistep Task
            /\b(mode\s+analisis|mode\s+analisa|analisislah|kerjakan\s+projek|buatkan\s+proyek|otomasi|automation)\b/i
        ];
    }

    /**
     * Klasifikasikan intent dari input pengguna
     * @param {string} text Prompt teks
     * @param {boolean} isMedia Apakah melampirkan media (gambar/video/dokumen)
     * @param {string|null} explicitCommand Command eksplisit (.agen, .ai, .fast, dll)
     * @param {boolean} isOwner Apakah pengguna adalah Owner
     * @returns {{ mode: 'fast' | 'agen', reason: string, isWork: boolean }}
     */
    classify(text = "", isMedia = false, explicitCommand = null, isOwner = false) {
        const cleanText = (text || "").trim();
        const lower = cleanText.toLowerCase();

        // 1. Command eksplisit .agen -> Selalu mode agen
        if (explicitCommand === "agen") {
            return { mode: "agen", reason: "explicit_agen_command", isWork: true };
        }

        // 2. Command eksplisit .fast atau .chat -> Selalu mode cepat
        if (explicitCommand === "fast" || explicitCommand === "chat") {
            return { mode: "fast", reason: "explicit_fast_command", isWork: false };
        }

        // 3. Cek apakah ada intent pekerjaan berat / riset / analisis / coding
        for (const pattern of this.workPatterns) {
            if (pattern.test(lower)) {
                return {
                    mode: "agen",
                    reason: `matched_work_intent`,
                    isWork: true
                };
            }
        }

        // 4. Default: Mode Cepat (Chatting & Vision Kilat)
        return {
            mode: "fast",
            reason: isMedia ? "simple_media_reading" : "casual_conversation",
            isWork: false
        };
    }
}

module.exports = new AIRouter();
