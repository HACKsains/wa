'use strict';

/**
 * ==============================================================================
 * ILMUNA WA BOT — cPANEL SETUP NODE.JS APP (PHUSION PASSENGER) ENTRYPOINT
 * ==============================================================================
 * Wrapper CommonJS (.cjs) untuk memuat hasil kompilasi TypeScript
 * (`dist/index.js`, ES Module: Baileys v7 + Baileys VoIP) secara aman di
 * cPanel -> Software -> Setup Node.js App (Phusion Passenger) tanpa ERR_REQUIRE_ESM.
 *
 * Setelan cPanel -> Setup Node.js App:
 * - Node.js version        : 20.x / 22.x / 24.x / 26.x
 * - Application mode       : Production
 * - Application root       : wa.ilmuna.my.id/bridge
 * - Application URL        : wa.ilmuna.my.id/wa-bridge
 * - Application startup    : app.cjs
 * - Lalu klik "Run NPM Install" -> "Start/Restart"
 * ==============================================================================
 */

import('./dist/index.js').catch((err) => {
  console.error('[Ilmuna WA Bridge TS] Gagal memuat dist/index.js:', err);
  process.exit(1);
});
