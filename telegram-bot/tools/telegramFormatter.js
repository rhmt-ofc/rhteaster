/**
 * telegramFormatter.js - Format konversi Markdown / Text ke HTML Telegram yang aman dan rapi
 */

function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function markdownToTelegramHtml(markdown) {
    if (!markdown) return "";
    let text = String(markdown);

    // 1. Simpan code blocks (```...```) agar tidak ter-replace regex lain
    const codeBlocks = [];
    text = text.replace(/```([a-zA-Z0-9_\-+]*)\n([\s\S]*?)```/g, (match, lang, code) => {
        const placeholder = `__CODE_BLOCK_${codeBlocks.length}__`;
        const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
        codeBlocks.push(`<pre><code${langAttr}>${escapeHtml(code.trimEnd())}</code></pre>`);
        return placeholder;
    });

    // 2. Simpan inline code (`...`)
    const inlineCodes = [];
    text = text.replace(/`([^`\n]+)`/g, (match, code) => {
        const placeholder = `__INLINE_CODE_${inlineCodes.length}__`;
        inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
        return placeholder;
    });

    // 3. Escape sisa teks
    text = escapeHtml(text);

    // 4. Bold: **teks**
    text = text.replace(/\*\*(.*?)\*\*/g, "<b>$1</b>");

    // 5. Italic: *teks* atau _teks_ (yang bukan di dalam kata)
    text = text.replace(/(^|[^\w*])\*([^\s*][^*]*?[^\s*])\*(?=[^\w*]|$)/g, "$1<i>$2</i>");
    text = text.replace(/(^|[^\w_])_([^\s_][^_]*?[^\s_])_(?=[^\w_]|$)/g, "$1<i>$2</i>");

    // 6. Headers (# Heading -> <b>Heading</b>)
    text = text.replace(/^###?\s+(.+)$/gm, "<b>$1</b>");
    text = text.replace(/^#\s+(.+)$/gm, "<b>$1</b>\n");

    // 7. Kembalikan code blocks dan inline codes
    codeBlocks.forEach((block, idx) => {
        text = text.replace(`__CODE_BLOCK_${idx}__`, block);
    });

    inlineCodes.forEach((code, idx) => {
        text = text.replace(`__INLINE_CODE_${idx}__`, code);
    });

    return text.trim();
}

module.exports = {
    escapeHtml,
    markdownToTelegramHtml
};
