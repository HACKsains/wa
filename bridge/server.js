/**
 * ==============================================================================
 * ILMUNA WA BOT — BAILEYS v7 NATIVE INTERACTIVE BUTTONS + BAILEYS-VOIP BRIDGE
 * ==============================================================================
 * Fitur Produksi:
 * - Chat & Native Interactive UI (gaya PANDAWA, 100% klik tombol/list, tanpa
 *   ketik perintah teks manual!) melalui `baileys@7.2+`:
 *   • Native Flow `quick_reply` buttons (hingga 10 tombol klik langsung)
 *   • Native Flow `single_select` list sheet (menu pilihan drawer)
 *   • Native Flow `cta_url` / `cta_call` / `cta_copy` buttons
 *   • Parser resmi `getInteractiveResponse(msg)` untuk seluruh klik tombol/list
 * - Caller & Anti-Call VoIP melalui `baileys-voip` (`createCallManager(sock)`):
 *   • Tangkap panggilan suara & video masuk via Rust/WASM VoIP engine
 *   • Auto-reject instan di seluruh perangkat tertaut via `offer.reject()`
 *   • Dukungan outbound VoIP call (`/api/calls/place`) & Call Link (`/api/calls/link`)
 * - Kompatibel ganda:
 *   1. cPanel "Setup Node.js App" (Phusion Passenger via `app.cjs`) + dual-listen
 *      localhost agar PHP langsung terhubung tanpa ubah konfigurasi
 *   2. PHP 1-Klik `BridgeManager.php` / Cron Watchdog
 * - Anti "Menunggu pesan ini...": `getMessage` store (1.000 pesan),
 *   `msgRetryCounterCache`, `makeCacheableSignalKeyStore`, & resolusi penuh `@lid`
 * ==============================================================================
 */

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Saring spam debug internal `libsignal` ("Closing session: SessionEntry { privKey... }")
const _origInfo = console.info.bind(console);
console.info = (...args) => {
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
  _origInfo(...args);
};

import pino from 'pino';
import QRCode from 'qrcode';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  getInteractiveResponse,
  getAggregateVotesInPollMessage,
} from 'baileys';

// Muat `baileys-voip` secara dinamis dengan fallback aman bila runtime belum memasangnya
let voipModule = null;
try {
  voipModule = await import('baileys-voip');
} catch (err) {
  console.warn('[VOIP] Paket baileys-voip belum tersedia (fallback ke rejectCall bawaan):', err.message);
}

// Baca konfigurasi sinkronisasi otomatis dari PHP (`bridge/runtime/bridge.env.json`)
// agar cPanel Setup Node.js App langsung mengikuti pengaturan DB tanpa perlu input env manual!
const RUNTIME_DIR = path.join(__dirname, 'runtime');
const ENV_JSON_FILE = path.join(RUNTIME_DIR, 'bridge.env.json');
function loadPhpBridgeConfig() {
  try {
    if (fs.existsSync(ENV_JSON_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ENV_JSON_FILE, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    }
  } catch {}
  return {};
}
const phpCfg = loadPhpBridgeConfig();

const IS_WINDOWS = process.platform === 'win32';
const DEFAULT_WEBHOOK_URL = IS_WINDOWS
  ? 'http://localhost/wa%20bot/webhook.php'
  : 'https://wa.ilmuna.my.id/webhook.php';

const PORT = parseInt(process.env.BRIDGE_PORT || String(phpCfg.port || '38421'), 10);
const SESSION = String(process.env.BRIDGE_SESSION || phpCfg.session || 'ilmuna_main');
const API_KEY = String(process.env.BRIDGE_API_KEY || phpCfg.api_key || '');
const WEBHOOK_URL = String(process.env.BRIDGE_WEBHOOK_URL || phpCfg.webhook_url || DEFAULT_WEBHOOK_URL);
const WEBHOOK_SECRET = String(
  process.env.BRIDGE_WEBHOOK_SECRET || phpCfg.webhook_secret || 'ilmuna_md_webhook_secret_2026'
);
const AUTH_DIR = path.join(__dirname, 'auth_info', SESSION);

let antiCallEnabled = process.env.BRIDGE_ANTI_CALL !== undefined
  ? process.env.BRIDGE_ANTI_CALL !== '0'
  : (phpCfg.anti_call_enabled !== undefined ? Boolean(phpCfg.anti_call_enabled) : true);

let sock = null;
let callManager = null;
let voipReady = false;
let connectionStatus = 'disconnected'; // disconnected | qr_pending | connected | idle
let latestQrRaw = null;
let latestQrDataUrl = null;
let connectedMe = null;
let reconnecting = false;
let consecutiveQrTimeouts = 0;
let lastWebhookStatus = null;

// Cache panggilan aktif: simpan JID mentah & deduplikasi event call
const callRawFromMap = new Map();
const handledCallIds = new Set();
const rejectedCallIds = new Set();
function rememberBoundedSet(set, value, maxSize = 200) {
  set.add(value);
  if (set.size > maxSize) {
    set.delete(set.values().next().value);
  }
}
function rememberCallRawFrom(callId, rawFrom) {
  if (!callId || !rawFrom) return;
  callRawFromMap.set(callId, rawFrom);
  if (callRawFromMap.size > 200) {
    callRawFromMap.delete(callRawFromMap.keys().next().value);
  }
}

// Cache retry Signal ringan (kompatibel interface CacheStore Baileys v7 tanpa dependensi ekstra)
function createRetryCache(maxEntries = 1000) {
  const map = new Map();
  return {
    get(key) { return map.get(key); },
    set(key, val) {
      map.set(key, val);
      if (map.size > maxEntries) {
        map.delete(map.keys().next().value);
      }
      return true;
    },
    del(key) { map.delete(key); },
    take(key) { const v = map.get(key); map.delete(key); return v; },
    flushAll() { map.clear(); },
  };
}
const msgRetryCounterCache = createRetryCache(1000);

// Store pesan terkirim & masuk (maks 1.000) untuk `getMessage` Signal Retry Receipt & dekripsi Poll
const messageStore = new Map();
function rememberMessage(msg) {
  const id = msg?.key?.id;
  if (!id || !msg?.message) return;
  messageStore.set(id, msg);
  if (messageStore.size > 1000) {
    messageStore.delete(messageStore.keys().next().value);
  }
}

// Pemetaan LID -> JID nomor HP asli + reverse lookup angka LID -> JID asli (@lid)
const lidToPnMap = new Map();
const lidDigitsToJid = new Map();
function rememberLidMapping(lid, pnJid) {
  if (!lid) return;
  const cleanLid = String(lid).split(':')[0];
  if (cleanLid.endsWith('@lid')) {
    const lidDigits = cleanLid.split('@')[0].replace(/\D+/g, '');
    if (lidDigits) {
      lidDigitsToJid.set(lidDigits, cleanLid);
      if (lidDigitsToJid.size > 2000) {
        lidDigitsToJid.delete(lidDigitsToJid.keys().next().value);
      }
    }
  }
  if (!pnJid) return;
  const cleanPn = String(pnJid).split(':')[0];
  if (cleanLid.endsWith('@lid') && cleanPn.endsWith('@s.whatsapp.net')) {
    lidToPnMap.set(cleanLid, cleanPn);
    if (lidToPnMap.size > 2000) {
      lidToPnMap.delete(lidToPnMap.keys().next().value);
    }
  }
}

function resolveJidFromLid(rawJid, altJid) {
  const raw = String(rawJid || '').trim();
  const alt = String(altJid || '').trim();
  if (raw.endsWith('@lid')) {
    rememberLidMapping(raw, alt && alt.endsWith('@s.whatsapp.net') ? alt : null);
  }
  if (alt && alt.endsWith('@s.whatsapp.net')) {
    return alt.split(':')[0];
  }
  if (raw.endsWith('@lid')) {
    const baseLid = raw.split(':')[0];
    const mapped = lidToPnMap.get(baseLid) || lidToPnMap.get(raw);
    if (mapped) return mapped;
    return baseLid;
  }
  return raw ? raw.split(':')[0] : '';
}

// Simpan metadata key pesan grup sementara (maks 500) agar revoke/delete 100% akurat
const recentGroupMessageKeys = new Map();
function rememberMessageKey(msgId, key) {
  if (!msgId || !key) return;
  recentGroupMessageKeys.set(msgId, key);
  if (recentGroupMessageKeys.size > 500) {
    recentGroupMessageKeys.delete(recentGroupMessageKeys.keys().next().value);
  }
}

// Helper kirim pesan + simpan otomatis ke messageStore (anti "Menunggu pesan ini...")
async function sendWaMessage(jid, content, opts = {}) {
  const sent = await sock.sendMessage(jid, content, opts);
  if (sent) rememberMessage(sent);
  const kind = content.interactive
    ? 'interactive'
    : content.list
      ? 'list'
      : content.poll
        ? 'poll'
        : content.text
          ? 'text'
          : 'media';
  console.log(`[WA:OUT] kind=${kind} to=${jid} id=${sent?.key?.id || '-'}`);
  return sent;
}

async function forwardWebhook(eventName, payloadObj) {
  if (!WEBHOOK_URL) return;
  const body = JSON.stringify({
    id: `${eventName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    event: eventName,
    session: SESSION,
    payload: payloadObj,
  });

  const sig = 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');

  try {
    const res = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Webhook-Source': 'md_bridge',
        'X-Webhook-Signature': sig,
      },
      body,
      signal: AbortSignal.timeout(12000),
    });
    const resText = await res.text().catch(() => '');
    if (!res.ok) {
      console.error(`[Webhook] HTTP ${res.status} untuk event ${eventName}: ${resText.slice(0, 200)}`);
    } else if (eventName !== 'session.status') {
      let summary = 'ok';
      try {
        const j = JSON.parse(resText);
        const firstRes = j?.data?.results?.[0];
        if (firstRes) {
          summary = `${firstRes.route_target || ''}:${firstRes.status || 'ok'}`;
          const sendErr = firstRes?.detail?.transport?.error
            || firstRes?.detail?.send_result?.error
            || firstRes?.detail?.reply_result?.error;
          if (sendErr) summary += ` (err: ${sendErr})`;
        }
      } catch {}
      console.log(`[Webhook] OK ${eventName} -> ${summary}`);
    }
  } catch (err) {
    console.error(`[Webhook] Gagal kirim ${eventName} ke ${WEBHOOK_URL}:`, err.message);
  }
}

/**
 * Pasang Baileys VoIP CallManager (`baileys-voip`) pada socket aktif
 */
async function attachVoipManager(activeSock) {
  if (callManager) {
    try {
      await callManager.destroy();
    } catch {}
    callManager = null;
    voipReady = false;
  }

  if (!voipModule || typeof voipModule.createCallManager !== 'function') {
    voipReady = false;
    return false;
  }

  try {
    callManager = voipModule.createCallManager(activeSock);
    voipReady = true;

    callManager.on('error', (err) => {
      console.error('[VOIP:ERR]', err?.message || err);
    });

    callManager.on('missed', (callId, reason, info) => {
      console.log(`[VOIP:MISSED] id=${callId} reason=${reason} from=${info?.from || '-'}`);
    });

    callManager.on('endedElsewhere', (callId, outcome) => {
      console.log(`[VOIP:ELSEWHERE] id=${callId} outcome=${outcome}`);
    });

    callManager.on('incoming', async (offer) => {
      if (!offer || !offer.id) return;
      const callId = offer.id;
      const rawFrom = String(offer.from || offer.caller || '').trim();
      const rawCaller = String(offer.caller || offer.from || '').trim();
      const callerPn = offer.callerPn ? String(offer.callerPn).trim() : '';

      console.log(
        `[VOIP:INCOMING] ${offer.isVideo ? 'VIDEO' : 'VOICE'} id=${callId} caller=${callerPn || rawCaller} from=${rawFrom} group=${Boolean(offer.isGroup)} name="${offer.name || ''}"`
      );

      if (handledCallIds.has(callId)) return;
      rememberBoundedSet(handledCallIds, callId);
      rememberCallRawFrom(callId, rawFrom);

      // 1. Auto-reject instan di seluruh perangkat via Rust/WASM `baileys-voip` (`offer.reject()`)
      let rejectedNow = false;
      if (antiCallEnabled) {
        try {
          await offer.reject();
          rejectedNow = true;
          rememberBoundedSet(rejectedCallIds, callId);
          console.log(`[VOIP:REJECT] Panggilan ditolak instan oleh baileys-voip: id=${callId}`);
        } catch (err) {
          console.error(`[VOIP:REJECT] Gagal via offer.reject():`, err?.message || err);
          try {
            await activeSock.rejectCall(callId, rawFrom);
            rejectedNow = true;
            rememberBoundedSet(rejectedCallIds, callId);
            console.log(`[VOIP:REJECT] Fallback sock.rejectCall berhasil: id=${callId}`);
          } catch (err2) {
            console.error('[VOIP:REJECT] Fallback rejectCall juga gagal:', err2?.message || err2);
          }
        }
      }

      // 2. Resolusi JID pemanggil & teruskan ke PHP AntiCallEngine (log, balasan tombol, auto-block spam)
      const callerJid = resolveJidFromLid(rawCaller, callerPn);
      await forwardWebhook('call.offer', {
        call_id: callId,
        from: callerJid,
        raw_from: rawFrom,
        caller_name: offer.name || '',
        already_rejected: rejectedNow,
        voip_engine: 'baileys-voip',
        isVideo: Boolean(offer.isVideo),
        isGroup: Boolean(offer.isGroup),
        call_type: offer.isVideo ? 'video' : 'voice',
        timestamp: Math.floor(Date.now() / 1000),
      });
    });

    console.log('[VOIP] baileys-voip CallManager aktif (WASM VoIP engine siap)');
    return true;
  } catch (err) {
    console.error('[VOIP] Gagal inisialisasi baileys-voip (fallback ke event call bawaan):', err?.message || err);
    callManager = null;
    voipReady = false;
    return false;
  }
}

async function initWhatsApp() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const logger = pino({ level: 'warn' });

  const authConfig = typeof makeCacheableSignalKeyStore === 'function'
    ? { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) }
    : state;

  sock = makeWASocket({
    version,
    auth: authConfig,
    logger,
    browser: ['Ilmuna WA Bot', 'Chrome', '2.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    msgRetryCounterCache,
    getMessage: async (key) => {
      const stored = messageStore.get(key?.id);
      return stored?.message || undefined;
    },
  });

  // Pasang Baileys VoIP CallManager untuk seluruh caller (incoming reject/accept & outbound call)
  const hasVoip = await attachVoipManager(sock);

  sock.ev.on('creds.update', saveCreds);

  // Kumpulkan pemetaan LID -> Nomor HP dari kontak & event lid-mapping.update
  sock.ev.on('contacts.upsert', (contacts) => {
    for (const c of contacts || []) {
      if (c?.lid && c?.id) rememberLidMapping(c.lid, c.id);
    }
  });
  sock.ev.on('contacts.update', (updates) => {
    for (const c of updates || []) {
      if (c?.lid && c?.id) rememberLidMapping(c.lid, c.id);
    }
  });
  sock.ev.on('lid-mapping.update', (mapping) => {
    if (mapping && typeof mapping === 'object') {
      if (mapping.lid && mapping.pn) rememberLidMapping(mapping.lid, mapping.pn);
      for (const [k, v] of Object.entries(mapping)) {
        if (String(k).endsWith('@lid') && String(v).endsWith('@s.whatsapp.net')) {
          rememberLidMapping(k, v);
        } else if (String(v).endsWith('@lid') && String(k).endsWith('@s.whatsapp.net')) {
          rememberLidMapping(v, k);
        }
      }
    }
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQrRaw = qr;
      connectionStatus = 'qr_pending';
      try {
        latestQrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
      } catch {
        latestQrDataUrl = null;
      }
      if (lastWebhookStatus !== 'qr_pending') {
        lastWebhookStatus = 'qr_pending';
        console.log(`[WA:${SESSION}] QR tersedia — pindai dari Dashboard Admin PHP.`);
      }
    }

    if (connection === 'open') {
      connectionStatus = 'connected';
      consecutiveQrTimeouts = 0;
      latestQrRaw = null;
      latestQrDataUrl = null;
      connectedMe = sock.user || null;
      if (connectedMe?.lid && connectedMe?.id) {
        rememberLidMapping(connectedMe.lid, connectedMe.id);
      }
      console.log(`[WA:${SESSION}] Terhubung sebagai ${connectedMe?.id || 'unknown'} (Baileys v7 + VoIP=${voipReady})`);
      if (lastWebhookStatus !== 'connected') {
        lastWebhookStatus = 'connected';
        await forwardWebhook('session.status', {
          status: 'connected',
          session: SESSION,
          me: connectedMe,
        });
      }
    }

    if (connection === 'close') {
      const wasConnected = connectionStatus === 'connected';
      connectionStatus = 'disconnected';
      latestQrRaw = null;
      latestQrDataUrl = null;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      console.warn(`[WA:${SESSION}] Koneksi tertutup (code=${statusCode}, loggedOut=${loggedOut})`);

      if (wasConnected && lastWebhookStatus !== 'disconnected') {
        lastWebhookStatus = 'disconnected';
        await forwardWebhook('session.status', { status: 'disconnected', session: SESSION });
      }

      // Hemat CPU cPanel: jika QR timeout 3x berturut-turut tanpa dipindai, masuk mode idle
      if (!wasConnected && (statusCode === 408 || statusCode === 428)) {
        consecutiveQrTimeouts += 1;
        if (consecutiveQrTimeouts >= 3) {
          connectionStatus = 'idle';
          console.log(`[WA:${SESSION}] QR belum dipindai (3x timeout). Masuk mode hemat CPU hingga Admin klik Ambil QR.`);
          return;
        }
      }

      if (!loggedOut && !reconnecting) {
        reconnecting = true;
        setTimeout(() => {
          reconnecting = false;
          initWhatsApp().catch((e) => console.error('[WA] Reconnect error:', e.message));
        }, 4000);
      }
    }
  });

  // Fallback panggilan masuk HANYA bila baileys-voip tidak aktif (hindari penanganan ganda!)
  if (!hasVoip) {
    sock.ev.on('call', async (callEvents) => {
      for (const c of callEvents || []) {
        if (!c || !c.id) continue;
        console.log(
          `[WA:CALL] status=${c.status} id=${c.id} from=${c.from || ''} chatId=${c.chatId || ''} video=${Boolean(c.isVideo)}`
        );
        if (c.status !== 'offer' && c.status !== 'ringing') continue;
        if (handledCallIds.has(c.id)) continue;
        rememberBoundedSet(handledCallIds, c.id);

        const rawFrom = String(c.from || c.chatId || '').trim();
        rememberCallRawFrom(c.id, rawFrom);

        let rejectedNow = false;
        if (antiCallEnabled && rawFrom) {
          try {
            await sock.rejectCall(c.id, rawFrom);
            rejectedNow = true;
            rememberBoundedSet(rejectedCallIds, c.id);
            console.log(`[WA:CALL] Auto-reject fallback berhasil: id=${c.id} from=${rawFrom}`);
          } catch (err) {
            console.error(`[WA:CALL] Gagal fallback auto-reject (${rawFrom}):`, err.message);
          }
        }

        const altPn = c.callerPn || (c.chatId && String(c.chatId).endsWith('@s.whatsapp.net') ? c.chatId : '');
        const callerJid = resolveJidFromLid(rawFrom, altPn);

        await forwardWebhook('call.offer', {
          call_id: c.id,
          from: callerJid,
          raw_from: rawFrom,
          already_rejected: rejectedNow,
          voip_engine: 'baileys_fallback',
          isVideo: Boolean(c.isVideo),
          call_type: c.isVideo ? 'video' : 'voice',
          timestamp: Math.floor(Date.now() / 1000),
        });
      }
    });
  }

  // Tangkap klik Poll (pollUpdateMessage) bila ada Poll aktif
  sock.ev.on('messages.update', async (updates) => {
    for (const { key, update } of updates || []) {
      if (!update?.pollUpdates || typeof getAggregateVotesInPollMessage !== 'function') continue;
      const pollCreation = messageStore.get(key?.id);
      if (!pollCreation?.message) continue;
      try {
        const votes = getAggregateVotesInPollMessage({
          message: pollCreation.message,
          pollUpdates: update.pollUpdates,
        });
        const chosen = (votes || []).find((v) => Array.isArray(v.voters) && v.voters.length > 0);
        if (!chosen) continue;
        const voterRaw = chosen.voters[chosen.voters.length - 1] || key.remoteJid || '';
        const voterJid = resolveJidFromLid(voterRaw, key.remoteJidAlt);
        if (!voterJid || voterJid === connectedMe?.id?.split(':')[0] + '@s.whatsapp.net') continue;
        console.log(`[WA:POLL] from=${voterJid} option="${chosen.name}"`);
        await forwardWebhook('poll.vote', {
          id: `poll_${key.id}_${Date.now()}`,
          chatId: voterJid,
          from: voterJid,
          fromMe: false,
          type: 'poll_vote',
          selectedOptions: [chosen.name],
          body: chosen.name,
          timestamp: Math.floor(Date.now() / 1000),
        });
      } catch (e) {
        console.error('[WA:POLL] Gagal dekripsi vote:', e.message);
      }
    }
  });

  // Tangkap pesan masuk (Private, Grup, Native Quick Reply Button, Single Select List)
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const m of messages || []) {
      if (!m.message || m.key?.fromMe) continue;
      const rawRemoteJid = m.key?.remoteJid || '';
      if (!rawRemoteJid || rawRemoteJid === 'status@broadcast' || rawRemoteJid.endsWith('@newsletter')) continue;

      rememberMessage(m);

      const isGroup = rawRemoteJid.endsWith('@g.us');
      const remoteJid = isGroup
        ? rawRemoteJid
        : resolveJidFromLid(rawRemoteJid, m.key.remoteJidAlt || m.key.senderPn);
      const rawParticipant = m.key.participant || '';
      const resolvedParticipant = resolveJidFromLid(rawParticipant, m.key.participantAlt || m.key.senderPn);
      const msgId = m.key.id || '';
      if (isGroup && msgId) {
        rememberMessageKey(msgId, m.key);
      }

      let msgType = 'text';
      let text = '';
      let buttonId = null;
      let buttonTitle = null;

      // 1. PRIORITAS UTAMA: Parser resmi Baileys v7 `getInteractiveResponse(m)`
      // Menangkap seluruh klik tombol `quick_reply`, `single_select` list, `buttons`, & `template`!
      const ir = typeof getInteractiveResponse === 'function' ? getInteractiveResponse(m) : undefined;
      if (ir) {
        if (ir.type === 'list' || (ir.type === 'native_flow' && (ir.name === 'single_select' || ir.id))) {
          msgType = 'list_reply';
          buttonId = String(ir.id || (ir.params && typeof ir.params === 'object' ? ir.params.id : '') || '');
          buttonTitle = String(ir.title || ir.text || buttonId);
          text = buttonTitle;
        } else {
          msgType = 'button_reply';
          buttonId = String(ir.id || '');
          buttonTitle = String(ir.text || ir.title || buttonId);
          text = buttonTitle;
        }
      } else {
        const content =
          m.message.ephemeralMessage?.message ||
          m.message.viewOnceMessage?.message ||
          m.message.viewOnceMessageV2?.message ||
          m.message;

        if (
          content.protocolMessage ||
          (content.senderKeyDistributionMessage && !content.conversation && !content.extendedTextMessage)
        ) {
          continue;
        }

        if (content.conversation) {
          text = content.conversation;
        } else if (content.extendedTextMessage?.text) {
          text = content.extendedTextMessage.text;
        } else if (content.imageMessage) {
          msgType = 'image';
          text = content.imageMessage.caption || '';
        } else if (content.documentMessage) {
          msgType = 'document';
          text = content.documentMessage.caption || content.documentMessage.fileName || '';
        } else if (content.videoMessage) {
          msgType = 'video';
          text = content.videoMessage.caption || '';
        } else if (content.audioMessage) {
          msgType = 'audio';
        } else {
          continue;
        }
      }

      const eventName = isGroup
        ? 'group.message'
        : msgType === 'button_reply'
          ? 'button.reply'
          : msgType === 'list_reply'
            ? 'list.reply'
            : 'message';

      const senderTarget = isGroup ? resolvedParticipant : remoteJid;
      console.log(
        `[WA:IN] ${eventName} from=${senderTarget} id=${buttonId || '-'} text="${text.slice(0, 60)}"`
      );

      await forwardWebhook(eventName, {
        id: msgId,
        chatId: remoteJid,
        from: senderTarget,
        participant: resolvedParticipant,
        pushName: m.pushName || '',
        fromMe: false,
        type: msgType,
        body: text,
        button_id: buttonId,
        button_title: buttonTitle,
        timestamp: Number(m.messageTimestamp || Math.floor(Date.now() / 1000)),
      });
    }
  });
}

export function normalizeJid(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (s.endsWith('@g.us')) return s;
  if (s.endsWith('@lid')) {
    const cleanLid = s.split(':')[0];
    return lidToPnMap.get(cleanLid) || cleanLid;
  }
  const userPart = s.split('@')[0].split(':')[0];
  const digits = userPart.replace(/\D+/g, '');
  if (!digits) return '';
  if (lidDigitsToJid.has(digits)) {
    const lidJid = lidDigitsToJid.get(digits);
    return lidToPnMap.get(lidJid) || lidJid;
  }
  if (s.endsWith('@s.whatsapp.net') || s.endsWith('@c.us')) return `${digits}@s.whatsapp.net`;
  const e164 = digits.startsWith('0') ? '62' + digits.slice(1) : digits.startsWith('8') ? '62' + digits : digits;
  return `${e164}@s.whatsapp.net`;
}

/**
 * Bangun payload Native Flow Interactive Buttons Baileys v7 (gaya PANDAWA — 100% klik tombol!)
 * Memisahkan `quick_reply` (maks 10) dan `cta_*` (maks 3) sesuai aturan grup WhatsApp.
 */
export function buildNativeButtonsPayloads(header, body, rawButtons, footer) {
  const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
  const cleanBody = String(body || '').trim() || 'Silakan pilih menu melalui tombol di bawah:';
  const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;

  const quickButtons = [];
  const ctaButtons = [];

  for (const [idx, btn] of (Array.isArray(rawButtons) ? rawButtons : []).entries()) {
    if (!btn || typeof btn !== 'object') continue;
    const label = String(btn.title || btn.text || '').trim();
    if (!label) continue;

    if (btn.type === 'url' || btn.type === 'cta_url' || btn.url) {
      if (btn.url && ctaButtons.length < 3) {
        ctaButtons.push({
          type: 'cta_url',
          text: label.slice(0, 24),
          url: String(btn.url).trim(),
        });
      }
    } else if (btn.type === 'call' || btn.type === 'cta_call') {
      if (btn.phoneNumber && ctaButtons.length < 3) {
        ctaButtons.push({
          type: 'cta_call',
          text: label.slice(0, 24),
          phoneNumber: String(btn.phoneNumber).trim(),
        });
      }
    } else if (btn.type === 'copy' || btn.type === 'cta_copy') {
      if (btn.code && ctaButtons.length < 3) {
        ctaButtons.push({
          type: 'cta_copy',
          text: label.slice(0, 24),
          code: String(btn.code).trim(),
        });
      }
    } else if (quickButtons.length < 10) {
      quickButtons.push({
        type: 'quick_reply',
        id: String(btn.id || `BTN_${idx + 1}`).trim(),
        text: label.slice(0, 24),
      });
    }
  }

  const messages = [];

  if (quickButtons.length > 0) {
    messages.push({
      interactive: {
        ...(cleanHeader ? { header: cleanHeader } : {}),
        body: cleanBody,
        ...(cleanFooter ? { footer: cleanFooter } : {}),
        nativeFlow: {
          buttons: quickButtons,
        },
      },
    });
  }

  if (ctaButtons.length > 0) {
    messages.push({
      interactive: {
        ...(quickButtons.length === 0 && cleanHeader ? { header: cleanHeader } : {}),
        body: quickButtons.length === 0 ? cleanBody : 'Tekan tombol tautan di bawah ini:',
        ...(cleanFooter ? { footer: cleanFooter } : {}),
        nativeFlow: {
          buttons: ctaButtons,
        },
      },
    });
  }

  if (messages.length === 0) {
    messages.push({ text: cleanBody });
  }

  return messages;
}

/**
 * Bangun payload Native Flow `single_select` List Sheet Baileys v7 (menu drawer gaya PANDAWA)
 */
export function buildNativeListPayload(header, body, buttonLabel, rawSections, footer) {
  const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
  const cleanBody = String(body || '').trim() || 'Silakan pilih layanan melalui menu di bawah:';
  const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;
  const triggerTitle = String(buttonLabel || '📋 Pilih Layanan').trim().slice(0, 24);

  const sections = [];
  for (const sec of Array.isArray(rawSections) ? rawSections : []) {
    if (!sec || !Array.isArray(sec.rows)) continue;
    const rows = [];
    for (const [rIdx, row] of sec.rows.entries()) {
      if (!row || !row.title) continue;
      rows.push({
        id: String(row.id || row.rowId || `ROW_${rIdx + 1}`).trim(),
        title: String(row.title).trim().slice(0, 24),
        description: row.description ? String(row.description).trim().slice(0, 72) : '',
      });
    }
    if (rows.length > 0) {
      sections.push({
        title: String(sec.title || 'Daftar Menu').trim().slice(0, 24),
        rows,
      });
    }
  }

  if (sections.length === 0) {
    return { text: cleanBody };
  }

  return {
    interactive: {
      ...(cleanHeader ? { header: cleanHeader } : {}),
      body: cleanBody,
      ...(cleanFooter ? { footer: cleanFooter } : {}),
      nativeFlow: {
        buttons: [
          {
            type: 'single_select',
            title: triggerTitle,
            sections,
          },
        ],
      },
    },
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) reject(new Error('Payload terlalu besar'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req, pathname) {
  // Healthcheck root `/` (dipakai cPanel Node.js App check) selalu izinkan GET ringan tanpa data sensitif
  if (req.method === 'GET' && (pathname === '/' || pathname === '/health')) return true;
  if (!API_KEY) return true;
  const headerKey = req.headers['x-api-key'] || '';
  const auth = req.headers['authorization'] || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return headerKey === API_KEY || bearer === API_KEY;
}

function normalizeRoutePath(rawUrl) {
  const urlObj = new URL(rawUrl || '/', `http://127.0.0.1:${PORT}`);
  let p = urlObj.pathname || '/';
  // Dukung subpath mount cPanel Setup Node.js App (mis. `/wa-bridge/api/...` -> `/api/...`)
  const apiIdx = p.indexOf('/api/');
  if (apiIdx > 0) {
    p = p.slice(apiIdx);
  }
  return p.replace(/\/+$/, '') || '/';
}

async function handleHttpRequest(req, res) {
  const pathname = normalizeRoutePath(req.url);
  const method = (req.method || 'GET').toUpperCase();

  if (!isAuthorized(req, pathname)) {
    return sendJson(res, 401, { error: 'API key tidak valid.' });
  }

  try {
    // 0. Healthcheck Root (ramah cPanel Setup Node.js App)
    if (method === 'GET' && (pathname === '/' || pathname === '/health')) {
      return sendJson(res, 200, {
        app: 'ilmuna-wa-bridge',
        version: '2.0.0',
        engine: 'baileys@7 + baileys-voip',
        interactive_mode: 'native_flow_buttons',
        voip_ready: voipReady,
        session: SESSION,
        status: connectionStatus,
        anti_call_enabled: antiCallEnabled,
        passenger: typeof globalThis.PhusionPassenger !== 'undefined',
        uptime_sec: Math.floor(process.uptime()),
      });
    }

    // 1. Status Session
    if (method === 'GET' && /^\/api\/sessions\/[^/]+\/status$/.test(pathname)) {
      return sendJson(res, 200, {
        app: 'ilmuna-wa-bridge',
        version: '2.0.0',
        engine: 'baileys@7 + baileys-voip',
        interactive_mode: 'native_flow_buttons',
        voip_ready: voipReady,
        session: SESSION,
        status: connectionStatus,
        me: connectedMe,
        port: PORT,
        anti_call_enabled: antiCallEnabled,
        passenger: typeof globalThis.PhusionPassenger !== 'undefined',
        uptime_sec: Math.floor(process.uptime()),
      });
    }

    // 2. Ambil QR Code (PNG Data URL) — bangunkan otomatis jika sedang mode hemat CPU (idle)
    if (method === 'GET' && /^\/api\/sessions\/[^/]+\/qr$/.test(pathname)) {
      if ((connectionStatus === 'idle' || connectionStatus === 'disconnected') && !reconnecting) {
        consecutiveQrTimeouts = 0;
        reconnecting = true;
        initWhatsApp()
          .catch((e) => console.error('[WA Wake Error]:', e.message))
          .finally(() => { reconnecting = false; });
        for (let i = 0; i < 6 && !latestQrDataUrl && connectionStatus !== 'connected'; i++) {
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      return sendJson(res, 200, {
        app: 'ilmuna-wa-bridge',
        session: SESSION,
        status: connectionStatus,
        qr_data_url: latestQrDataUrl,
        qr_raw: latestQrRaw,
      });
    }

    // 3. Minta Pairing Code 8 Digit (Tanpa Scan Kamera)
    if (method === 'POST' && /^\/api\/sessions\/[^/]+\/pairing-code$/.test(pathname)) {
      const body = await readJsonBody(req);
      const phone = String(body.phone || '').replace(/\D+/g, '');
      if (!phone) {
        return sendJson(res, 400, { error: 'Nomor HP kosong.' });
      }
      if (connectionStatus === 'connected') {
        return sendJson(res, 409, { error: 'WhatsApp sudah terhubung.' });
      }
      if (!sock || connectionStatus === 'idle' || connectionStatus === 'disconnected') {
        consecutiveQrTimeouts = 0;
        await initWhatsApp();
        await new Promise((r) => setTimeout(r, 2000));
      }
      const rawCode = await sock.requestPairingCode(phone);
      const formatted = String(rawCode || '').replace(/(.{4})(?=.)/g, '$1-');
      return sendJson(res, 200, { success: true, pairing_code: formatted || rawCode, phone });
    }

    // 3B. Logout & Hapus Sesi Auth agar bisa scan nomor baru
    if (method === 'POST' && /^\/api\/sessions\/[^/]+\/logout$/.test(pathname)) {
      try {
        if (sock) await sock.logout();
      } catch {}
      connectionStatus = 'disconnected';
      latestQrRaw = null;
      latestQrDataUrl = null;
      connectedMe = null;
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
      setTimeout(() => initWhatsApp().catch((e) => console.error('[WA Reinit Error]:', e.message)), 1500);
      return sendJson(res, 200, { success: true, status: 'logged_out' });
    }

    // 3C. Graceful shutdown via HTTP agar PHP bisa menghentikan daemon dalam <5ms
    if (method === 'POST' && /^\/api\/sessions\/[^/]+\/shutdown$/.test(pathname)) {
      sendJson(res, 200, { success: true, status: 'shutting_down' });
      setTimeout(() => gracefulShutdown('HTTP_SHUTDOWN'), 100);
      return;
    }

    // 3D. Sinkron toggle Anti-Call secara live dari Dashboard PHP tanpa perlu restart bridge
    if (method === 'POST' && pathname === '/api/config/anti-call') {
      const cfg = await readJsonBody(req);
      antiCallEnabled = Boolean(cfg.enabled);
      console.log(`[VOIP:CONFIG] Instant Anti-Call auto-reject = ${antiCallEnabled ? 'ON' : 'OFF'}`);
      return sendJson(res, 200, { success: true, anti_call_enabled: antiCallEnabled, voip_ready: voipReady });
    }

    // Pastikan WhatsApp terhubung untuk aksi kirim/VoIP/moderasi
    if (!sock || connectionStatus !== 'connected') {
      return sendJson(res, 503, { error: `WhatsApp belum terhubung (status: ${connectionStatus}).` });
    }

    const body = method === 'POST' ? await readJsonBody(req) : {};

    // 4. Kirim Teks
    if (method === 'POST' && pathname === '/api/sendText') {
      const jid = normalizeJid(body.chatId);
      const msgPayload = { text: String(body.text || '') };
      if (Array.isArray(body.mentions) && body.mentions.length > 0) {
        msgPayload.mentions = body.mentions.map(normalizeJid).filter(Boolean);
      }
      const sent = await sendWaMessage(jid, msgPayload);
      return sendJson(res, 200, { id: sent?.key?.id || null, status: 'sent' });
    }

    // 5. Kirim Native Interactive Buttons (gaya PANDAWA: quick_reply / cta_url, BUKAN teks angka!)
    if (method === 'POST' && pathname === '/api/sendButtons') {
      const jid = normalizeJid(body.chatId);
      const payloads = buildNativeButtonsPayloads(body.header, body.body, body.buttons || [], body.footer);
      let lastSent = null;
      for (const p of payloads) {
        lastSent = await sendWaMessage(jid, p);
      }
      return sendJson(res, 200, {
        id: lastSent?.key?.id || null,
        status: 'sent',
        mode: 'native_interactive_buttons',
        count: payloads.length,
      });
    }

    // 6. Kirim Native Interactive List Sheet (gaya PANDAWA: single_select drawer!)
    if (method === 'POST' && pathname === '/api/sendList') {
      const jid = normalizeJid(body.chatId);
      const payload = buildNativeListPayload(
        body.header,
        body.body,
        body.buttonLabel || '📋 Pilih Menu',
        body.sections || [],
        body.footer
      );
      const sent = await sendWaMessage(jid, payload);
      return sendJson(res, 200, {
        id: sent?.key?.id || null,
        status: 'sent',
        mode: 'native_single_select_list',
      });
    }

    // 7. Kirim Interactive Poll (opsional)
    if (method === 'POST' && pathname === '/api/sendPoll') {
      const jid = normalizeJid(body.chatId);
      const poll = body.poll || {};
      const sent = await sendWaMessage(jid, {
        poll: {
          name: String(poll.name || 'Pilih Menu:'),
          values: Array.isArray(poll.options) ? poll.options.slice(0, 12).map(String) : ['Menu Utama'],
          selectableCount: poll.multipleAnswers ? 0 : 1,
          messageSecret: crypto.randomBytes(32),
        },
      });
      return sendJson(res, 200, { id: sent?.key?.id || null, status: 'sent' });
    }

    // 8. Kirim Media (Image / Document / Video / Audio)
    if (method === 'POST' && pathname === '/api/sendMedia') {
      const jid = normalizeJid(body.chatId);
      const mType = String(body.mediaType || 'image').toLowerCase();
      const mediaUrl = String(body.mediaUrl || '');
      const caption = String(body.caption || '');
      const payload =
        mType === 'document'
          ? { document: { url: mediaUrl }, fileName: body.filename || 'dokumen.pdf', caption }
          : mType === 'video'
            ? { video: { url: mediaUrl }, caption }
            : mType === 'audio'
              ? { audio: { url: mediaUrl }, mimetype: 'audio/mp4' }
              : { image: { url: mediaUrl }, caption };
      const sent = await sendWaMessage(jid, payload);
      return sendJson(res, 200, { id: sent?.key?.id || null, status: 'sent' });
    }

    // 9. Hapus Pesan Pelanggaran di Grup (Revoke for everyone)
    if (method === 'POST' && pathname === '/api/groups/deleteMessage') {
      const groupJid = normalizeJid(body.groupJid);
      const messageId = String(body.messageId || '');
      const storedKey = recentGroupMessageKeys.get(messageId);
      const key = storedKey || {
        remoteJid: groupJid,
        fromMe: false,
        id: messageId,
        participant: body.participantJid ? normalizeJid(body.participantJid) : undefined,
      };
      await sock.sendMessage(groupJid, { delete: key });
      return sendJson(res, 200, { success: true, deleted: messageId });
    }

    // 10. Kick Anggota Grup
    if (method === 'POST' && pathname === '/api/groups/kick') {
      const groupJid = normalizeJid(body.groupJid);
      const participants = (Array.isArray(body.participants) ? body.participants : []).map(normalizeJid).filter(Boolean);
      const resp = await sock.groupParticipantsUpdate(groupJid, participants, 'remove');
      return sendJson(res, 200, { success: true, result: resp });
    }

    // 11. Tolak Panggilan Masuk via Baileys VoIP (Anti-Call)
    if (method === 'POST' && pathname === '/api/calls/reject') {
      const callId = String(body.callId || '');
      if (callId && rejectedCallIds.has(callId)) {
        return sendJson(res, 200, { success: true, rejected: callId, already_rejected: true, voip_ready: voipReady });
      }
      const pendingOffer = callManager?.ringing?.get(callId);
      if (pendingOffer) {
        await pendingOffer.reject();
      } else {
        const from = (callId && callRawFromMap.get(callId)) || normalizeJid(body.from);
        await sock.rejectCall(callId, from);
      }
      if (callId) rememberBoundedSet(rejectedCallIds, callId);
      console.log(`[VOIP:CALL] Rejected via API: id=${callId}`);
      return sendJson(res, 200, { success: true, rejected: callId, voip_ready: voipReady });
    }

    // 11B. Outbound VoIP Call via `baileys-voip` (panggilan keluar 1:1 suara/video + audio opsional)
    if (method === 'POST' && pathname === '/api/calls/place') {
      if (!callManager || !voipReady) {
        return sendJson(res, 503, { error: 'Engine baileys-voip belum aktif.' });
      }
      const jid = normalizeJid(body.chatId || body.phone);
      if (!jid) return sendJson(res, 400, { error: 'Nomor tujuan panggilan kosong.' });
      const isVideo = Boolean(body.video);
      const call = await callManager.place(jid, { video: isVideo });
      if (body.audioPath && typeof voipModule.createAudioPlayer === 'function') {
        voipModule.entersState(call, voipModule.CallStatus.Active, 30000)
          .then(() => {
            const player = voipModule.createAudioPlayer({ behaviors: { noSubscriber: 'stop' } });
            call.subscribe(player);
            player.play(voipModule.createAudioResource(String(body.audioPath)));
            player.on(voipModule.AudioPlayerStatus.Idle, () => {
              call.hangup().catch(() => {});
            });
          })
          .catch(() => {
            call.hangup().catch(() => {});
          });
      }
      return sendJson(res, 200, { success: true, call_id: call.id, to: jid, video: isVideo });
    }

    // 11C. Buat WhatsApp Call Link via `baileys-voip`
    if (method === 'POST' && pathname === '/api/calls/link') {
      if (!callManager || !voipReady) {
        return sendJson(res, 503, { error: 'Engine baileys-voip belum aktif.' });
      }
      const media = String(body.media || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
      const link = await callManager.createCallLink(media);
      return sendJson(res, 200, { success: true, link });
    }

    // 12. Blokir Kontak Spam Call
    if (method === 'POST' && pathname === '/api/contacts/block') {
      const chatId = normalizeJid(body.chatId);
      await sock.updateBlockStatus(chatId, 'block');
      return sendJson(res, 200, { success: true, blocked: chatId });
    }

    // 13. Buka Blokir Kontak (sinkron dengan tombol Buka Blokir di Dashboard Anti-Call PHP)
    if (method === 'POST' && pathname === '/api/contacts/unblock') {
      const chatId = normalizeJid(body.chatId);
      await sock.updateBlockStatus(chatId, 'unblock');
      return sendJson(res, 200, { success: true, unblocked: chatId });
    }

    return sendJson(res, 404, { error: `Endpoint ${method} ${pathname} tidak ditemukan.` });
  } catch (err) {
    console.error(`[HTTP ${pathname}] Error:`, err.message);
    return sendJson(res, 500, { error: err.message });
  }
}

const servers = [];

function startServers() {
  const isPassenger = typeof globalThis.PhusionPassenger !== 'undefined';

  if (isPassenger) {
    // Mode cPanel "Setup Node.js App" (Phusion Passenger):
    // 1. Layani URL aplikasi cPanel lewat Passenger
    // 2. Sekaligus dengarkan `127.0.0.1:PORT` agar PHP lokal tetap nyambung <1ms tanpa ubah setting!
    try {
      globalThis.PhusionPassenger.configure({ autoInstall: false });
    } catch {}

    const passengerServer = http.createServer(handleHttpRequest);
    passengerServer.listen('passenger', () => {
      console.log(`[Ilmuna WA Bridge] Running under cPanel Phusion Passenger (session=${SESSION})`);
    });
    servers.push(passengerServer);

    const localServer = http.createServer(handleHttpRequest);
    localServer.on('error', (err) => {
      console.warn(`[Ilmuna WA Bridge] Local port 127.0.0.1:${PORT} dilewati (${err.code}); gunakan URL cPanel Node.js App.`);
    });
    localServer.listen(PORT, '127.0.0.1', () => {
      console.log(`[Ilmuna WA Bridge] Local PHP bridge aktif di http://127.0.0.1:${PORT} (session=${SESSION})`);
    });
    servers.push(localServer);
  } else {
    const server = http.createServer(handleHttpRequest);
    server.on('error', (err) => {
      console.error(`[Ilmuna WA Bridge] Server bind error on 127.0.0.1:${PORT}: ${err.code || err.message}`);
      process.exit(1);
    });
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`[Ilmuna WA Bridge] Listening on http://127.0.0.1:${PORT} (session=${SESSION})`);
    });
    servers.push(server);
  }

  initWhatsApp().catch((e) => console.error('[WA Init Error]:', e.message));
}

async function gracefulShutdown(signal) {
  console.log(`[Ilmuna WA Bridge] Menerima sinyal ${signal}, menutup Baileys & VoIP dengan bersih...`);
  if (callManager) {
    try { await callManager.destroy(); } catch {}
  }
  for (const s of servers) {
    try { s.close(); } catch {}
  }
  process.exit(0);
}

// Hanya boot otomatis saat dijalankan langsung atau lewat app.cjs (bukan saat di-import unit test)
const isTestMode = process.env.BRIDGE_TEST_MODE === '1';
if (!isTestMode) {
  process.on('SIGTERM', () => { gracefulShutdown('SIGTERM'); });
  process.on('SIGINT', () => { gracefulShutdown('SIGINT'); });
  startServers();
}
