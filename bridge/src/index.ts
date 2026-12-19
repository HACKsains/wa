/**
 * ==============================================================================
 * ILMUNA ECOSYSTEM WA BOT — MAIN TYPESCRIPT ENTRYPOINT
 * ==============================================================================
 * Stack: TypeScript (strict ESM) + Baileys v7 (Native Flow PANDAWA Buttons) +
 *        Baileys VoIP (Rust/WASM CallManager) + cPanel Phusion Passenger Dual-Listen
 * Ekosistem: Ilmuna Learn · Ilmuna SIAKAD · Margo One SSO · Guardian Dome
 * ==============================================================================
 */

import type { Server } from 'node:http';
import { loadBridgeConfig } from './config.js';
import { createBridgeHttpServers } from './http.js';
import { WebhookForwarder } from './webhook.js';
import { WhatsAppBridge } from './whatsapp.js';

// Saring spam debug internal `libsignal` ("Closing session: SessionEntry { privKey... }")
const origInfo = console.info.bind(console);
console.info = (...args: unknown[]): void => {
  const first = typeof args[0] === 'string' ? args[0] : '';
  if (
    first.startsWith('Closing session:') ||
    first.startsWith('Closing stale open session') ||
    first.startsWith('Removing old closed session') ||
    first.startsWith('Migrating session to:') ||
    first.startsWith('Opening session:')
  ) {
    return;
  }
  origInfo(...args);
};

export {
  buildCarouselPayload,
  buildCtaCopyPayload,
  buildNativeButtonsPayloads,
  buildNativeListPayload,
  parseIncomingInteractive,
} from './interactive.js';
export { LidMapper } from './stores.js';
export { VoipCallService } from './voip.js';
export { WhatsAppBridge } from './whatsapp.js';

export function bootstrapBridge(): { bridge: WhatsAppBridge; servers: Server[] } {
  const config = loadBridgeConfig();
  const webhook = new WebhookForwarder(config);
  const bridge = new WhatsAppBridge(config, webhook);

  let servers: Server[] = [];
  const gracefulShutdown = async (signal: string): Promise<void> => {
    console.log(`[Ilmuna WA Bridge TS] Menerima sinyal ${signal}, menutup Baileys & VoIP dengan bersih...`);
    await bridge.shutdown();
    for (const s of servers) {
      try {
        s.close();
      } catch {
        // Ignore close error
      }
    }
    process.exit(0);
  };

  servers = createBridgeHttpServers(config, bridge, (reason) => {
    void gracefulShutdown(reason);
  });

  bridge.init().catch((err: unknown) => {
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
