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
export { buildCarouselPayload, buildCtaCopyPayload, buildNativeButtonsPayloads, buildNativeListPayload, parseIncomingInteractive, } from './interactive.js';
export { LidMapper } from './stores.js';
export { VoipCallService } from './voip.js';
export { WhatsAppBridge } from './whatsapp.js';
export function bootstrapBridge() {
    const config = loadBridgeConfig();
    attachFileLogTee(config.runtimeDir);
    console.log(`[Ilmuna WA Bridge TS] Booting v2.1.0 (session=${config.session}, webhook=${config.webhookUrl}, antiCall=${config.initialAntiCallEnabled})`);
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
    bridge.init().catch((err) => {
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
