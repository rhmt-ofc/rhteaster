const https = require("https");
const http = require("http");

async function downloadTikTok(url) {
    const apiUrl = `https://api.nexray.eu.cc/downloader/tiktok?url=${encodeURIComponent(url)}`;
    
    return new Promise((resolve, reject) => {
        const req = https.get(apiUrl, { timeout: 25000 }, (res) => {
            let data = "";
            res.on("data", chunk => data += chunk);
            res.on("end", () => {
                try {
                    const json = JSON.parse(data);
                    if (!json.status || !json.result) {
                        return reject(new Error("Gagal mengambil data video dari TikTok."));
                    }
                    resolve(json.result);
                } catch (e) {
                    reject(new Error("Format respon API tidak valid."));
                }
            });
        });

        req.on("error", (err) => reject(err));
        req.on("timeout", () => {
            req.destroy();
            reject(new Error("Koneksi ke endpoint TikTok timeout."));
        });
    });
}

function getBuffer(mediaUrl) {
    return new Promise((resolve, reject) => {
        if (!mediaUrl) {
            return reject(new Error("URL media kosong atau tidak ditemukan."));
        }
        let urlStr = typeof mediaUrl === "string" ? mediaUrl : (mediaUrl.url || String(mediaUrl));
        if (!urlStr || typeof urlStr !== "string" || !urlStr.startsWith("http")) {
            return reject(new Error("URL media tidak valid: " + String(mediaUrl)));
        }

        const protocol = urlStr.startsWith("https") ? https : http;
        const req = protocol.get(urlStr, { timeout: 35000 }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return resolve(getBuffer(res.headers.location));
            }
            const chunks = [];
            res.on("data", chunk => chunks.push(chunk));
            res.on("end", () => resolve(Buffer.concat(chunks)));
        });
        req.on("error", reject);
        req.on("timeout", () => {
            req.destroy();
            reject(new Error("Timeout mengunduh media"));
        });
    });
}

module.exports = {
    downloadTikTok,
    getBuffer
};
