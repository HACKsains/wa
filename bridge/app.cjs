'use strict';

/**
 * ==============================================================================
 * ILMUNA WA BOT — cPANEL SETUP NODE.JS APP (PHUSION PASSENGER) ENTRYPOINT
 * ==============================================================================
 * Wrapper CommonJS (.cjs) untuk memuat `server.js` (ES Module: Baileys v7 +
 * Baileys VoIP) secara aman di cPanel -> Setup Node.js App (Phusion Passenger)
 * tanpa galat `ERR_REQUIRE_ESM`.
 *
 * Cara pakai di cPanel -> Software -> Setup Node.js App:
 * - Node.js version        : 20.x / 22.x / 24.x / 26.x
 * - Application mode       : Production
 * - Application root       : wa.ilmuna.my.id/bridge
 * - Application startup    : app.cjs
 * - Lalu klik "Run NPM Install" -> "Start/Restart"
 * ==============================================================================
 */

import('./server.js').catch((err) => {
  console.error('[Ilmuna WA Bridge] Gagal memuat server.js (ESM):', err);
  process.exit(1);
});
