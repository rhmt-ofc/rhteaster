/**
 * Antigravity Hot Reloader for WhatsApp Bot
 * Mengawasi file modul & helper, membersihkan require.cache, dan memuat ulang modul secara otomatis
 * tanpa perlu merestart proses Node.js / PM2, menjaga koneksi WhatsApp Baileys tetap aktif!
 */

const fs = require("fs");
const path = require("path");

class HotReloader {
    constructor() {
        this.registry = new Map(); // fullPath -> entry
        this.debounceTimers = new Map();
    }

    /**
     * Daftarkan file modul untuk dipantau dan di-load secara dinamis
     */
    register(relPath, baseDir = __dirname) {
        const fullPath = require.resolve(path.resolve(baseDir, relPath));

        if (this.registry.has(fullPath)) {
            return this.registry.get(fullPath).proxy;
        }

        let currentModule;
        try {
            currentModule = require(fullPath);
        } catch (err) {
            console.error(`[HOT RELOADER] Initial load error for ${relPath}:`, err);
            throw err;
        }

        const entry = {
            relPath,
            fullPath,
            currentModule,
            reloadCount: 0,
            lastReloaded: Date.now(),
            proxy: null,
            watcher: null
        };

        // Buat Proxy agar akses properti & method selalu merujuk ke modul terkini
        const proxy = new Proxy({}, {
            get: (target, prop) => {
                const mod = entry.currentModule;
                if (!mod) return undefined;
                const val = mod[prop];
                if (typeof val === "function") {
                    return val.bind(mod);
                }
                return val;
            },
            set: (target, prop, value) => {
                if (entry.currentModule) {
                    entry.currentModule[prop] = value;
                }
                return true;
            },
            has: (target, prop) => {
                return entry.currentModule ? (prop in entry.currentModule) : false;
            },
            ownKeys: (target) => {
                return entry.currentModule ? Reflect.ownKeys(entry.currentModule) : [];
            },
            getOwnPropertyDescriptor: (target, prop) => {
                return entry.currentModule ? Object.getOwnPropertyDescriptor(entry.currentModule, prop) : undefined;
            }
        });

        entry.proxy = proxy;
        this.registry.set(fullPath, entry);

        // Pasang watcher
        this._attachWatcher(entry);

        return proxy;
    }

    _attachWatcher(entry) {
        try {
            if (entry.watcher) {
                try { entry.watcher.close(); } catch (_) {}
            }
            if (fs.existsSync(entry.fullPath)) {
                const watcher = fs.watch(entry.fullPath, (eventType) => {
                    this._debouncedReload(entry);
                });
                if (watcher.unref) watcher.unref();
                entry.watcher = watcher;
            }
        } catch (err) {
            console.error(`[HOT RELOADER] Gagal watch file ${entry.relPath}:`, err.message);
        }
    }

    _debouncedReload(entry) {
        if (this.debounceTimers.has(entry.fullPath)) {
            clearTimeout(this.debounceTimers.get(entry.fullPath));
        }

        const timer = setTimeout(() => {
            this.debounceTimers.delete(entry.fullPath);
            this.reloadModule(entry.fullPath);
            // Re-attach watcher in case editor did atomic swap/rename
            this._attachWatcher(entry);
        }, 150);

        this.debounceTimers.set(entry.fullPath, timer);
    }

    /**
     * Reload modul tunggal dari disk
     */
    reloadModule(fullPath) {
        const entry = this.registry.get(fullPath);
        if (!entry) return false;

        const baseName = path.basename(entry.fullPath);
        try {
            // Hapus dari cache require Node.js
            delete require.cache[entry.fullPath];

            // Load versi terbaru
            const freshModule = require(entry.fullPath);
            entry.currentModule = freshModule;
            entry.reloadCount++;
            entry.lastReloaded = Date.now();

            console.log(`[HOT RELOAD] ⚡ Berhasil reload: ${baseName} (v${entry.reloadCount})`);
            return true;
        } catch (err) {
            console.error(`[HOT RELOAD ERROR] ❌ Gagal reload ${baseName}:`, err.message);
            // Tetap pertahankan modul lama agar bot tidak crash
            return false;
        }
    }

    /**
     * Reload seluruh modul terdaftar sekaligus
     */
    reloadAll() {
        const results = [];
        for (const [fullPath, entry] of this.registry.entries()) {
            const success = this.reloadModule(fullPath);
            results.push({
                file: path.basename(fullPath),
                success,
                reloadCount: entry.reloadCount
            });
        }
        return results;
    }

    /**
     * Dapatkan status ringkasan modul
     */
    getStatus() {
        const list = [];
        for (const [fullPath, entry] of this.registry.entries()) {
            list.push({
                name: path.basename(fullPath),
                reloadCount: entry.reloadCount,
                lastReloaded: new Date(entry.lastReloaded).toLocaleTimeString("id-ID")
            });
        }
        return list;
    }
}

const instance = new HotReloader();

module.exports = instance;
