/**
 * ==============================================================================
 * ILMUNA WA BOT — TYPED HTTP API & cPANEL PHUSION PASSENGER SERVER
 * ==============================================================================
 * Melayani seluruh panggilan dari PHP (`BridgeMdDriver`, `BridgeManager`,
 * `InteractiveMenuEngine`, `NotifyHandler`, `AntiCallEngine`) sekaligus
 * kompatibel 100% dengan cPanel "Setup Node.js App" (dual-listen Passenger +
 * localhost 127.0.0.1:PORT).
 * ==============================================================================
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { buildCarouselPayload, buildCtaCopyFallbackText, buildCtaCopyPayload, buildNativeButtonsPayloads, buildNativeListPayload, buildPollButtonsPayloads, buildPollListPayloads, } from './interactive.js';
function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}
function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => {
            raw += chunk.toString();
            if (raw.length > 5 * 1024 * 1024) {
                reject(new Error('Payload terlalu besar'));
            }
        });
        req.on('end', () => {
            if (!raw.trim())
                return resolve({});
            try {
                const parsed = JSON.parse(raw);
                resolve(parsed && typeof parsed === 'object' ? parsed : {});
            }
            catch {
                reject(new Error('JSON tidak valid'));
            }
        });
        req.on('error', reject);
    });
}
function normalizeRoutePath(rawUrl, port) {
    const urlObj = new URL(rawUrl ?? '/', `http://127.0.0.1:${port}`);
    let p = urlObj.pathname || '/';
    // Dukung subpath mount cPanel Setup Node.js App (mis. `/wa-bridge/api/...` -> `/api/...`)
    const apiIdx = p.indexOf('/api/');
    if (apiIdx > 0) {
        p = p.slice(apiIdx);
    }
    return p.replace(/\/+$/, '') || '/';
}
function isHealthPath(pathname) {
    if (pathname === '/' || pathname === '/health')
        return true;
    // Izinkan mount path tunggal cPanel Setup Node.js App (mis. `/wa-bridge`) sebagai healthcheck
    return !pathname.startsWith('/api') && /^\/[a-zA-Z0-9_-]+$/.test(pathname);
}
function isAuthorized(req, pathname, config) {
    if (req.method === 'GET' && isHealthPath(pathname))
        return true;
    const headerKey = String(req.headers['x-api-key'] ?? '').trim();
    const bridgeSecret = String(req.headers['x-bridge-secret'] ?? '').trim();
    const auth = String(req.headers.authorization ?? '');
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (config.apiKey !== '') {
        return headerKey === config.apiKey || bearer === config.apiKey;
    }
    // Tanpa API_KEY eksplisit: izinkan X-Bridge-Secret (= webhookSecret) ATAU loopback lokal murni (tanpa X-Forwarded-For)
    if (config.webhookSecret !== '' && (bridgeSecret === config.webhookSecret || headerKey === config.webhookSecret)) {
        return true;
    }
    const remoteAddr = String(req.socket?.remoteAddress ?? '');
    const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
    const hasProxyHeader = Boolean(req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
    return isLoopback && !hasProxyHeader;
}
export function createBridgeHttpServers(config, bridge, onRequestShutdown) {
    const handleHttpRequest = async (req, res) => {
        const pathname = normalizeRoutePath(req.url, config.port);
        const method = (req.method ?? 'GET').toUpperCase();
        if (!isAuthorized(req, pathname, config)) {
            console.warn(`[HTTP:401] Rejected ${method} ${pathname} (ip=${req.socket?.remoteAddress ?? '-'})`);
            return sendJson(res, 401, { error: 'Autentikasi bridge diperlukan.' });
        }
        try {
            // 0. Root / Mount-Path Healthcheck (cPanel Setup Node.js App — tanpa bocorkan nomor WA)
            if (method === 'GET' && isHealthPath(pathname)) {
                const snap = bridge.getSnapshot();
                return sendJson(res, 200, {
                    app: snap.app,
                    version: snap.version,
                    language: snap.language,
                    engine: snap.engine,
                    interactive_mode: snap.interactive_mode,
                    voip_ready: snap.voip_ready,
                    status: snap.status,
                    anti_call_enabled: snap.anti_call_enabled,
                    uptime_sec: snap.uptime_sec,
                });
            }
            // 1. Status Session
            if (method === 'GET' && /^\/api\/sessions\/[^/]+\/status$/.test(pathname)) {
                return sendJson(res, 200, bridge.getSnapshot());
            }
            // 2. Ambil QR Code (bangunkan otomatis bila idle)
            if (method === 'GET' && /^\/api\/sessions\/[^/]+\/qr$/.test(pathname)) {
                const qrRes = await bridge.wakeForQr();
                return sendJson(res, 200, {
                    app: 'ilmuna-wa-bridge',
                    session: config.session,
                    ...qrRes,
                });
            }
            // 3. Minta Pairing Code 8-Digit
            if (method === 'POST' && /^\/api\/sessions\/[^/]+\/pairing-code$/.test(pathname)) {
                const body = await readJsonBody(req);
                try {
                    const result = await bridge.requestPairingCode(String(body.phone ?? ''));
                    return sendJson(res, 200, { success: true, ...result });
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    const code = msg.includes('sudah terhubung') ? 409 : 400;
                    return sendJson(res, code, { error: msg });
                }
            }
            // 3B. Logout & Reset Sesi
            if (method === 'POST' && /^\/api\/sessions\/[^/]+\/logout$/.test(pathname)) {
                await bridge.logoutAndReset();
                return sendJson(res, 200, { success: true, status: 'logged_out' });
            }
            // 3C. Graceful Shutdown via HTTP (<5ms dari PHP)
            if (method === 'POST' && /^\/api\/sessions\/[^/]+\/shutdown$/.test(pathname)) {
                sendJson(res, 200, { success: true, status: 'shutting_down' });
                setTimeout(() => onRequestShutdown('HTTP_SHUTDOWN'), 100);
                return;
            }
            // 3D. Sinkron toggle Anti-Call live dari Dashboard PHP
            if (method === 'POST' && pathname === '/api/config/anti-call') {
                const cfg = await readJsonBody(req);
                bridge.voip.setAntiCallEnabled(Boolean(cfg.enabled));
                return sendJson(res, 200, {
                    success: true,
                    anti_call_enabled: bridge.voip.isAntiCallEnabled(),
                    voip_ready: bridge.voip.isVoipReady(),
                });
            }
            // 3E. Sinkron mode tombol Baileys live (`interactive_poll` | `native_flow` | `native_and_poll`)
            if (method === 'POST' && pathname === '/api/config/button-mode') {
                const cfg = await readJsonBody(req);
                const applied = bridge.setButtonMode(String(cfg.mode ?? cfg.button_mode ?? 'interactive_poll'));
                return sendJson(res, 200, {
                    success: true,
                    interactive_mode: applied,
                });
            }
            // Seluruh endpoint di bawah ini wajib WhatsApp terhubung
            if (!bridge.isConnected()) {
                return sendJson(res, 503, { error: `WhatsApp belum terhubung (status: ${bridge.getStatus()}).` });
            }
            const body = method === 'POST' ? await readJsonBody(req) : {};
            const sock = bridge.getSocket();
            if (!sock) {
                return sendJson(res, 503, { error: 'Socket WhatsApp tidak tersedia.' });
            }
            // 4. Kirim Teks
            if (method === 'POST' && pathname === '/api/sendText') {
                const mentions = Array.isArray(body.mentions)
                    ? body.mentions.map((m) => bridge.lidMapper.normalizeOutboundJid(String(m))).filter(Boolean)
                    : undefined;
                const sent = await bridge.sendMessage(String(body.chatId ?? ''), {
                    text: String(body.text ?? ''),
                    ...(mentions && mentions.length > 0 ? { mentions } : {}),
                });
                return sendJson(res, 200, { id: sent?.key?.id ?? null, status: 'sent' });
            }
            const resolveButtonMode = (raw) => {
                const s = String(raw ?? '').trim().toLowerCase();
                if (s === 'interactive_poll' || s === 'native_flow' || s === 'native_and_poll') {
                    return s;
                }
                return bridge.getButtonMode();
            };
            // 4B. Uji Diagnostik 3-Format (Teks Biasa + Native Flow v9 + Menu Klik Poll)
            if (method === 'POST' && pathname === '/api/testDiagnostic') {
                const diag = await bridge.sendDiagnosticSuite(String(body.chatId ?? body.phone ?? ''));
                return sendJson(res, 200, { success: true, ...diag });
            }
            // 5. Kirim Tombol Interaktif (Native Poll 1-Klik / Native Flow PANDAWA v9 + Auto-Fallback)
            if (method === 'POST' && pathname === '/api/sendButtons') {
                const targetJid = String(body.chatId ?? '');
                const btnMode = resolveButtonMode(body.buttonMode);
                const rawBtns = body.buttons;
                if (btnMode === 'interactive_poll') {
                    const payloads = buildPollButtonsPayloads(body.header, body.body, rawBtns, body.footer);
                    let lastId = null;
                    for (const p of payloads) {
                        const sent = await bridge.sendMessage(targetJid, p);
                        if (sent?.key?.id)
                            lastId = sent.key.id;
                    }
                    return sendJson(res, 200, {
                        id: lastId,
                        status: 'sent',
                        mode: 'interactive_poll',
                        count: payloads.length,
                    });
                }
                const nativePayloads = buildNativeButtonsPayloads(body.header, body.body, rawBtns, body.footer);
                let lastId = null;
                let nativeFailed = false;
                for (const p of nativePayloads) {
                    try {
                        const sent = await bridge.sendMessage(targetJid, p);
                        if (sent?.key?.id)
                            lastId = sent.key.id;
                    }
                    catch (err) {
                        nativeFailed = true;
                        const errMsg = err instanceof Error ? err.message : String(err);
                        console.warn(`[WA:FALLBACK] native_flow buttons ditolak (${errMsg}) -> fallback ke interactive_poll`);
                        break;
                    }
                }
                if (nativeFailed || btnMode === 'native_and_poll') {
                    const pollPayloads = buildPollButtonsPayloads(body.header, body.body, rawBtns, body.footer);
                    for (const p of pollPayloads) {
                        const sent = await bridge.sendMessage(targetJid, p);
                        if (sent?.key?.id)
                            lastId = sent.key.id;
                    }
                    return sendJson(res, 200, {
                        id: lastId,
                        status: 'sent',
                        mode: nativeFailed ? 'interactive_poll_fallback' : 'native_and_poll',
                        count: pollPayloads.length,
                    });
                }
                return sendJson(res, 200, {
                    id: lastId,
                    status: 'sent',
                    mode: 'native_interactive_buttons',
                    count: nativePayloads.length,
                });
            }
            // 6. Kirim Daftar Layanan (Native Poll 1-Klik / Native Single Select List Drawer PANDAWA)
            if (method === 'POST' && pathname === '/api/sendList') {
                const targetJid = String(body.chatId ?? '');
                const btnMode = resolveButtonMode(body.buttonMode);
                const rawSections = body.sections;
                const btnLabel = body.buttonLabel ?? '📋 Pilih Layanan';
                if (btnMode === 'interactive_poll') {
                    const payloads = buildPollListPayloads(body.header, body.body, btnLabel, rawSections, body.footer);
                    let lastId = null;
                    for (const p of payloads) {
                        const sent = await bridge.sendMessage(targetJid, p);
                        if (sent?.key?.id)
                            lastId = sent.key.id;
                    }
                    return sendJson(res, 200, {
                        id: lastId,
                        status: 'sent',
                        mode: 'interactive_poll_list',
                        count: payloads.length,
                    });
                }
                let lastId = null;
                let nativeFailed = false;
                try {
                    const payload = buildNativeListPayload(body.header, body.body, btnLabel, rawSections, body.footer);
                    const sent = await bridge.sendMessage(targetJid, payload);
                    if (sent?.key?.id)
                        lastId = sent.key.id;
                }
                catch (err) {
                    nativeFailed = true;
                    const errMsg = err instanceof Error ? err.message : String(err);
                    console.warn(`[WA:FALLBACK] native_flow list ditolak (${errMsg}) -> fallback ke interactive_poll`);
                }
                if (nativeFailed || btnMode === 'native_and_poll') {
                    const pollPayloads = buildPollListPayloads(body.header, body.body, btnLabel, rawSections, body.footer);
                    for (const p of pollPayloads) {
                        const sent = await bridge.sendMessage(targetJid, p);
                        if (sent?.key?.id)
                            lastId = sent.key.id;
                    }
                    return sendJson(res, 200, {
                        id: lastId,
                        status: 'sent',
                        mode: nativeFailed ? 'interactive_poll_fallback' : 'native_and_poll',
                    });
                }
                return sendJson(res, 200, {
                    id: lastId,
                    status: 'sent',
                    mode: 'native_single_select_list',
                });
            }
            // 6B. Kirim Tombol Salin Kode (OTP Margo One SSO / VA Pembayaran GSM / NISN)
            if (method === 'POST' && pathname === '/api/sendCtaCopy') {
                const targetJid = String(body.chatId ?? '');
                const btnMode = resolveButtonMode(body.buttonMode);
                const headerArg = body.header;
                const bodyArg = String(body.body ?? '');
                const btnTextArg = String(body.buttonText ?? '📋 Salin Kode');
                const codeArg = String(body.code ?? '');
                const footerArg = body.footer;
                if (btnMode === 'interactive_poll') {
                    const sent = await bridge.sendMessage(targetJid, buildCtaCopyFallbackText(headerArg, bodyArg, btnTextArg, codeArg, footerArg));
                    return sendJson(res, 200, {
                        id: sent?.key?.id ?? null,
                        status: 'sent',
                        mode: 'cta_copy_formatted',
                    });
                }
                try {
                    const payload = buildCtaCopyPayload(headerArg, bodyArg, btnTextArg, codeArg, footerArg);
                    const sent = await bridge.sendMessage(targetJid, payload);
                    if (btnMode === 'native_and_poll') {
                        await bridge.sendMessage(targetJid, buildCtaCopyFallbackText(headerArg, bodyArg, btnTextArg, codeArg, footerArg));
                    }
                    return sendJson(res, 200, {
                        id: sent?.key?.id ?? null,
                        status: 'sent',
                        mode: 'native_cta_copy',
                    });
                }
                catch (err) {
                    const errMsg = err instanceof Error ? err.message : String(err);
                    console.warn(`[WA:FALLBACK] native cta_copy ditolak (${errMsg}) -> fallback teks kode salin`);
                    const sent = await bridge.sendMessage(targetJid, buildCtaCopyFallbackText(headerArg, bodyArg, btnTextArg, codeArg, footerArg));
                    return sendJson(res, 200, {
                        id: sent?.key?.id ?? null,
                        status: 'sent',
                        mode: 'cta_copy_fallback',
                    });
                }
            }
            // 6C. Kirim Native Carousel Cards (Showcase Portal Learn / SIAKAD / SSO)
            if (method === 'POST' && pathname === '/api/sendCarousel') {
                const payload = buildCarouselPayload(String(body.body ?? 'Pilih layanan ekosistem Ilmuna:'), body.footer, body.cards ?? []);
                const sent = await bridge.sendMessage(String(body.chatId ?? ''), payload);
                return sendJson(res, 200, {
                    id: sent?.key?.id ?? null,
                    status: 'sent',
                    mode: 'native_carousel',
                });
            }
            // 7. Kirim Interactive Poll (opsional)
            if (method === 'POST' && pathname === '/api/sendPoll') {
                const poll = (body.poll && typeof body.poll === 'object' ? body.poll : {});
                const opts = Array.isArray(poll.options) ? poll.options.slice(0, 12).map(String) : ['Menu Utama'];
                const sent = await bridge.sendMessage(String(body.chatId ?? ''), {
                    poll: {
                        name: String(poll.name ?? 'Pilih Menu:'),
                        values: opts,
                        selectableCount: poll.multipleAnswers ? 0 : 1,
                        messageSecret: crypto.randomBytes(32),
                    },
                });
                return sendJson(res, 200, { id: sent?.key?.id ?? null, status: 'sent' });
            }
            // 8. Kirim Media (Image / Document / Video / Audio)
            if (method === 'POST' && pathname === '/api/sendMedia') {
                const mType = String(body.mediaType ?? 'image').toLowerCase();
                const mediaUrl = String(body.mediaUrl ?? '');
                const caption = String(body.caption ?? '');
                const content = mType === 'document'
                    ? {
                        document: { url: mediaUrl },
                        mimetype: String(body.mimetype ?? 'application/pdf'),
                        fileName: String(body.filename ?? 'dokumen.pdf'),
                        caption,
                    }
                    : mType === 'video'
                        ? { video: { url: mediaUrl }, caption }
                        : mType === 'audio'
                            ? { audio: { url: mediaUrl }, mimetype: 'audio/mp4' }
                            : { image: { url: mediaUrl }, caption };
                const sent = await bridge.sendMessage(String(body.chatId ?? ''), content);
                return sendJson(res, 200, { id: sent?.key?.id ?? null, status: 'sent' });
            }
            // 9. Hapus Pesan Pelanggaran Grup (Revoke)
            if (method === 'POST' && pathname === '/api/groups/deleteMessage') {
                const messageId = String(body.messageId ?? '');
                await bridge.deleteGroupMessage(String(body.groupJid ?? ''), messageId, body.participantJid ? String(body.participantJid) : undefined);
                return sendJson(res, 200, { success: true, deleted: messageId });
            }
            // 10. Kick Anggota Grup
            if (method === 'POST' && pathname === '/api/groups/kick') {
                const participants = Array.isArray(body.participants) ? body.participants.map(String) : [];
                const resp = await bridge.kickGroupMembers(String(body.groupJid ?? ''), participants);
                return sendJson(res, 200, { success: true, result: resp });
            }
            // 11. Tolak Panggilan Masuk via Baileys VoIP
            if (method === 'POST' && pathname === '/api/calls/reject') {
                const callId = String(body.callId ?? '');
                const { alreadyRejected } = await bridge.voip.rejectByApi(sock, callId, String(body.from ?? ''));
                return sendJson(res, 200, {
                    success: true,
                    rejected: callId,
                    already_rejected: alreadyRejected,
                    voip_ready: bridge.voip.isVoipReady(),
                });
            }
            // 11B. Outbound VoIP Call 1:1 via Baileys VoIP
            if (method === 'POST' && pathname === '/api/calls/place') {
                const target = String(body.chatId ?? body.phone ?? '');
                const resCall = await bridge.voip.placeOutboundCall(target, Boolean(body.video), body.audioPath ? String(body.audioPath) : undefined);
                return sendJson(res, 200, { success: true, ...resCall });
            }
            // 11C. Buat WhatsApp Call Link via Baileys VoIP
            if (method === 'POST' && pathname === '/api/calls/link') {
                const media = String(body.media ?? 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
                const link = await bridge.voip.createCallLink(media);
                return sendJson(res, 200, { success: true, link });
            }
            // 12. Blokir Kontak Spam Call
            if (method === 'POST' && pathname === '/api/contacts/block') {
                const blocked = await bridge.setBlockStatus(String(body.chatId ?? ''), 'block');
                return sendJson(res, 200, { success: true, blocked });
            }
            // 13. Buka Blokir Kontak
            if (method === 'POST' && pathname === '/api/contacts/unblock') {
                const unblocked = await bridge.setBlockStatus(String(body.chatId ?? ''), 'unblock');
                return sendJson(res, 200, { success: true, unblocked });
            }
            return sendJson(res, 404, { error: `Endpoint ${method} ${pathname} tidak ditemukan.` });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`[HTTP ${pathname}] Error:`, msg);
            return sendJson(res, 500, { error: msg });
        }
    };
    const servers = [];
    const passenger = globalThis.PhusionPassenger;
    if (passenger) {
        try {
            passenger.configure({ autoInstall: false });
        }
        catch {
            // Ignore if Passenger already configured
        }
        const passengerServer = http.createServer((req, res) => {
            void handleHttpRequest(req, res);
        });
        passengerServer.listen('passenger', () => {
            console.log(`[Ilmuna WA Bridge TS] Running under cPanel Phusion Passenger (session=${config.session})`);
        });
        servers.push(passengerServer);
        const localServer = http.createServer((req, res) => {
            void handleHttpRequest(req, res);
        });
        localServer.on('error', (err) => {
            console.warn(`[Ilmuna WA Bridge TS] Local port 127.0.0.1:${config.port} dilewati (${err.code ?? err.message}); gunakan URL cPanel Node.js App.`);
        });
        localServer.listen(config.port, '127.0.0.1', () => {
            console.log(`[Ilmuna WA Bridge TS] Local PHP bridge aktif di http://127.0.0.1:${config.port} (session=${config.session})`);
        });
        servers.push(localServer);
    }
    else {
        const server = http.createServer((req, res) => {
            void handleHttpRequest(req, res);
        });
        server.on('error', (err) => {
            console.error(`[Ilmuna WA Bridge TS] Server bind error on 127.0.0.1:${config.port}: ${err.code ?? err.message}`);
            process.exit(1);
        });
        server.listen(config.port, '127.0.0.1', () => {
            console.log(`[Ilmuna WA Bridge TS] Listening on http://127.0.0.1:${config.port} (session=${config.session})`);
        });
        servers.push(server);
    }
    return servers;
}
