/**
 * ==============================================================================
 * ILMUNA ECOSYSTEM WA BOT — MAIN TYPESCRIPT ENTRYPOINT
 * ==============================================================================
 * Stack: TypeScript (strict ESM) + Baileys v7 (Native Flow PANDAWA Buttons) +
 *        Baileys VoIP (Rust/WASM CallManager) + cPanel Phusion Passenger Dual-Listen
 * Ekosistem: Ilmuna Learn · Ilmuna SIAKAD · Margo One SSO · Guardian Dome
 * ==============================================================================
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadBridgeConfig } from './config.js';
import { createBridgeHttpServers } from './http.js';
import { WebhookForwarder } from './webhook.js';
import { WhatsAppBridge } from './whatsapp.js';
// Tee log ke bridge/runtime/bridge.log saat berjalan di cPanel Setup Node.js App (LSNode/Passenger)
// agar Dashboard Admin PHP -> "Log Baileys" selalu menampilkan log real-time!
function attachFileLogTee(runtimeDir) {
    if (process.env.BRIDGE_LOG_DIRECT === '1')
        return;
    try {
        fs.mkdirSync(runtimeDir, { recursive: true });
        const logPath = path.join(runtimeDir, 'bridge.log');
        const writeLine = (level, args) => {
            try {
                if (fs.existsSync(logPath) && fs.statSync(logPath).size > 200 * 1024) {
                    fs.writeFileSync(logPath, '');
                }
                const ts = new Date().toISOString().slice(11, 19);
                const text = args
                    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
                    .join(' ');
                fs.appendFileSync(logPath, `[${ts}] ${level ? `[${level}] ` : ''}${text}\n`);
            }
            catch {
                // Non-blocking
            }
        };
        const origLog = console.log.bind(console);
        const origWarn = console.warn.bind(console);
        const origErr = console.error.bind(console);
        console.log = (...args) => {
            origLog(...args);
            writeLine('', args);
        };
        console.warn = (...args) => {
            origWarn(...args);
            writeLine('WARN', args);
        };
        console.error = (...args) => {
            origErr(...args);
            writeLine('ERR', args);
        };
    }
    catch {
        // Abaikan jika direktori tidak writable
    }
}
// Saring spam debug internal `libsignal` ("Closing session: SessionEntry { privKey... }")
const origInfo = console.info.bind(console);
console.info = (...args) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (first.startsWith('Closing session:') ||
        first.startsWith('Closing stale open session') ||
        first.startsWith('Removing old closed session') ||
        first.startsWith('Migrating session to:') ||
        first.startsWith('Opening session:')) {
        return;
    }
    origInfo(...args);
};
export { buildCarouselPayload, buildCtaCopyFallbackText, buildCtaCopyPayload, buildNativeButtonsPayloads, buildNativeListPayload, buildPollButtonsPayloads, buildPollListPayloads, parseIncomingInteractive, } from './interactive.js';
export { LidMapper } from './stores.js';
export { VoipCallService } from './voip.js';
export { WhatsAppBridge } from './whatsapp.js';
async function stopStaleLocalDuplicate(config) {
    if (process.env.BRIDGE_LOG_DIRECT === '1')
        return;
    let killedAny = false;
    // 1. Jika ada PID daemon PHP lokal lama di bridge/runtime/bridge.pid, hentikan bersih!
    const pidFile = path.join(config.runtimeDir, 'bridge.pid');
    try {
        if (fs.existsSync(pidFile)) {
            const oldPid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
            if (oldPid > 0 && oldPid !== process.pid) {
                try {
                    process.kill(oldPid, 'SIGTERM');
                    killedAny = true;
                    console.log(`[Ilmuna WA Bridge TS] Menghentikan daemon lokal duplikat (PID ${oldPid}) agar bebas konflik 440.`);
                }
                catch {
                    // Proses sudah tidak aktif
                }
            }
            fs.unlinkSync(pidFile);
        }
    }
    catch {
        // Non-blocking
    }
    // 2. Minta proses lokal lama di 127.0.0.1:PORT berhenti bersih lewat HTTP shutdown (<1s)
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (config.apiKey)
            headers['X-Api-Key'] = config.apiKey;
        if (config.webhookSecret)
            headers['X-Bridge-Secret'] = config.webhookSecret;
        const res = await fetch(`http://127.0.0.1:${config.port}/api/sessions/${encodeURIComponent(config.session)}/shutdown`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(1200) });
        if (res.ok) {
            killedAny = true;
            console.log(`[Ilmuna WA Bridge TS] Daemon lokal lama di 127.0.0.1:${config.port} dihentikan bersih.`);
        }
    }
    catch {
        // Tidak ada daemon lokal di port tersebut — normal!
    }
    if (killedAny) {
        await new Promise((r) => setTimeout(r, 700));
    }
}
export function bootstrapBridge() {
    const config = loadBridgeConfig();
    attachFileLogTee(config.runtimeDir);
    console.log(`[Ilmuna WA Bridge TS] Booting v2.2.0 (session=${config.session}, webhook=${config.webhookUrl}, antiCall=${config.initialAntiCallEnabled}, buttonMode=${config.initialButtonMode})`);
    const webhook = new WebhookForwarder(config);
    const bridge = new WhatsAppBridge(config, webhook);
    let servers = [];
    const gracefulShutdown = async (signal) => {
        console.log(`[Ilmuna WA Bridge TS] Menerima sinyal ${signal}, menutup Baileys & VoIP dengan bersih...`);
        await bridge.shutdown();
        for (const s of servers) {
            try {
                s.close();
            }
            catch {
                // Ignore close error
            }
        }
        process.exit(0);
    };
    servers = createBridgeHttpServers(config, bridge, (reason) => {
        void gracefulShutdown(reason);
    });
    stopStaleLocalDuplicate(config)
        .then(() => bridge.init())
        .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[WA Init Error]:', msg);
    });
    process.on('SIGTERM', () => {
        void gracefulShutdown('SIGTERM');
    });
    process.on('SIGINT', () => {
        void gracefulShutdown('SIGINT');
    });
    return { bridge, servers };
}
if (process.env.BRIDGE_TEST_MODE !== '1') {
    bootstrapBridge();
}
