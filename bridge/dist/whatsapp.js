/**
 * ==============================================================================
 * ILMUNA WA BOT — BAILEYS v7 WHATSAPP SOCKET CONTROLLER (TYPESCRIPT)
 * ==============================================================================
 * Mengelola seluruh siklus hidup WhatsApp Multi-Device:
 * - Autentikasi `useMultiFileAuthState` + `makeCacheableSignalKeyStore`
 * - QR Code (Data URL) & 8-Digit Pairing Code + mode hemat CPU (`idle`)
 * - Signal E2E `getMessage` store + `msgRetryCounterCache` (anti "Menunggu pesan ini...")
 * - Pemetaan penuh `@lid` (`contacts.*`, `lid-mapping.update`, `remoteJidAlt`)
 * - Pengiriman pesan native interactive (gaya PANDAWA) & tangkap klik via `getInteractiveResponse`
 * - Integrasi penuh `VoipCallService` (`baileys-voip`)
 * ==============================================================================
 */
import fs from 'node:fs';
import pino from 'pino';
import QRCode from 'qrcode';
import { buildInteractiveMessage, DisconnectReason, fetchLatestBaileysVersion, generateWAMessageFromContent, getAggregateVotesInPollMessage, getBizNodeForMessage, makeCacheableSignalKeyStore, makeWASocket, prepareWAMessageMedia, useMultiFileAuthState, } from 'baileys';
import { parseIncomingInteractive } from './interactive.js';
import { BoundedGroupKeyStore, BoundedMessageStore, createBoundedRetryCache, LidMapper, } from './stores.js';
import { VoipCallService } from './voip.js';
export class WhatsAppBridge {
    config;
    webhook;
    retryCache = createBoundedRetryCache(1000);
    messageStore = new BoundedMessageStore(1000);
    groupKeys = new BoundedGroupKeyStore(500);
    lidMapper = new LidMapper(2000);
    voip;
    sock = null;
    status = 'disconnected';
    latestQrRaw = null;
    latestQrDataUrl = null;
    connectedMe = null;
    reconnecting = false;
    initInFlight = false;
    consecutiveQrTimeouts = 0;
    lastWebhookStatus = null;
    constructor(config, webhook) {
        this.config = config;
        this.webhook = webhook;
        this.voip = new VoipCallService({
            antiCallEnabled: config.initialAntiCallEnabled,
            voiceGreetingPath: config.voiceGreetingPath,
            lidMapper: this.lidMapper,
            webhook: this.webhook,
        });
    }
    getSocket() {
        return this.sock;
    }
    getStatus() {
        return this.status;
    }
    isConnected() {
        return this.sock !== null && this.status === 'connected';
    }
    getSnapshot() {
        const isPassenger = typeof globalThis.PhusionPassenger !== 'undefined';
        return {
            app: 'ilmuna-wa-bridge',
            version: '2.1.0',
            language: 'typescript',
            engine: 'baileys@7 + baileys-voip',
            interactive_mode: 'native_flow_buttons',
            ecosystem: ['ilmuna-learn', 'ilmuna-siakad', 'margo-one-sso', 'guardian-dome'],
            voip_ready: this.voip.isVoipReady(),
            session: this.config.session,
            status: this.status,
            me: this.connectedMe,
            port: this.config.port,
            anti_call_enabled: this.voip.isAntiCallEnabled(),
            passenger: isPassenger,
            uptime_sec: Math.floor(process.uptime()),
        };
    }
    async init() {
        if (this.initInFlight) {
            return;
        }
        this.initInFlight = true;
        try {
            await this.initInternal();
        }
        finally {
            this.initInFlight = false;
        }
    }
    async initInternal() {
        fs.mkdirSync(this.config.authDir, { recursive: true });
        const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);
        const { version } = await fetchLatestBaileysVersion();
        const logger = pino({ level: 'warn' });
        if (this.sock) {
            try {
                this.sock.ev.removeAllListeners('connection.update');
                this.sock.ev.removeAllListeners('messages.upsert');
                this.sock.ev.removeAllListeners('creds.update');
            }
            catch {
                // Non-blocking cleanup
            }
        }
        const authConfig = {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger),
        };
        const activeSock = makeWASocket({
            version,
            auth: authConfig,
            logger,
            browser: ['Ilmuna WA Bot', 'Chrome', '2.1.0'],
            markOnlineOnConnect: false,
            syncFullHistory: false,
            msgRetryCounterCache: this.retryCache,
            getMessage: async (key) => {
                const stored = this.messageStore.get(key?.id);
                return stored?.message ?? undefined;
            },
        });
        this.sock = activeSock;
        // Pasang Baileys VoIP CallManager (dengan fallback aman bila tidak tersedia)
        await this.voip.attach(activeSock);
        activeSock.ev.on('creds.update', saveCreds);
        // Kumpulkan pemetaan LID -> Nomor HP dari kontak & lid-mapping
        activeSock.ev.on('contacts.upsert', (contacts) => {
            for (const c of contacts || []) {
                if (c?.lid && c?.id)
                    this.lidMapper.remember(c.lid, c.id);
            }
        });
        activeSock.ev.on('contacts.update', (updates) => {
            for (const c of updates || []) {
                if (c?.lid && c?.id)
                    this.lidMapper.remember(c.lid, c.id);
            }
        });
        // Event `lid-mapping.update` pada Baileys v7+
        activeSock.ev.on('lid-mapping.update', (mapping) => {
            if (!mapping || typeof mapping !== 'object')
                return;
            const rec = mapping;
            if (typeof rec.lid === 'string' && typeof rec.pn === 'string') {
                this.lidMapper.remember(rec.lid, rec.pn);
            }
            for (const [k, v] of Object.entries(rec)) {
                if (typeof v !== 'string')
                    continue;
                if (k.endsWith('@lid') && v.endsWith('@s.whatsapp.net')) {
                    this.lidMapper.remember(k, v);
                }
                else if (v.endsWith('@lid') && k.endsWith('@s.whatsapp.net')) {
                    this.lidMapper.remember(v, k);
                }
            }
        });
        activeSock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;
            if (qr) {
                this.latestQrRaw = qr;
                this.status = 'qr_pending';
                try {
                    this.latestQrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
                }
                catch {
                    this.latestQrDataUrl = null;
                }
                if (this.lastWebhookStatus !== 'qr_pending') {
                    this.lastWebhookStatus = 'qr_pending';
                    console.log(`[WA:${this.config.session}] QR tersedia — pindai dari Dashboard Admin PHP.`);
                }
            }
            if (connection === 'open') {
                this.status = 'connected';
                this.consecutiveQrTimeouts = 0;
                this.latestQrRaw = null;
                this.latestQrDataUrl = null;
                this.connectedMe = activeSock.user
                    ? {
                        id: activeSock.user.id,
                        lid: activeSock.user.lid,
                        name: activeSock.user.name,
                    }
                    : null;
                if (this.connectedMe?.lid && this.connectedMe?.id) {
                    this.lidMapper.remember(this.connectedMe.lid, this.connectedMe.id);
                }
                console.log(`[WA:${this.config.session}] Terhubung sebagai ${this.connectedMe?.id ?? 'unknown'} (TS · Baileys v7 · VoIP=${this.voip.isVoipReady()})`);
                if (this.lastWebhookStatus !== 'connected') {
                    this.lastWebhookStatus = 'connected';
                    await this.webhook.forward('session.status', {
                        status: 'connected',
                        session: this.config.session,
                        me: this.connectedMe,
                    });
                }
            }
            if (connection === 'close') {
                const wasConnected = this.status === 'connected';
                this.status = 'disconnected';
                this.latestQrRaw = null;
                this.latestQrDataUrl = null;
                const errObj = lastDisconnect?.error;
                const statusCode = errObj?.output?.statusCode;
                const loggedOut = statusCode === DisconnectReason.loggedOut;
                console.warn(`[WA:${this.config.session}] Koneksi tertutup (code=${statusCode}, loggedOut=${loggedOut})`);
                if (wasConnected && this.lastWebhookStatus !== 'disconnected') {
                    this.lastWebhookStatus = 'disconnected';
                    await this.webhook.forward('session.status', {
                        status: 'disconnected',
                        session: this.config.session,
                    });
                }
                // Hemat CPU cPanel: jika QR timeout 3x berturut-turut tanpa dipindai, masuk mode idle
                if (!wasConnected && (statusCode === 408 || statusCode === 428)) {
                    this.consecutiveQrTimeouts += 1;
                    if (this.consecutiveQrTimeouts >= 3) {
                        this.status = 'idle';
                        console.log(`[WA:${this.config.session}] QR belum dipindai (3x timeout). Masuk mode hemat CPU hingga Admin klik Ambil QR.`);
                        return;
                    }
                }
                if (!loggedOut && !this.reconnecting) {
                    this.reconnecting = true;
                    const isConflict = statusCode === 440;
                    if (isConflict) {
                        console.warn(`[WA:CONFLICT] Sesi ditimpa instance lain (code=440). Pastikan hanya 1 bridge aktif (pakai cPanel Setup Node.js App SAJA, hentikan daemon ganda!). Menunggu 20 detik...`);
                    }
                    setTimeout(() => {
                        this.reconnecting = false;
                        this.init().catch((e) => {
                            const msg = e instanceof Error ? e.message : String(e);
                            console.error('[WA] Reconnect error:', msg);
                        });
                    }, isConflict ? 20000 : 4000);
                }
            }
        });
        // Tangkap klik Poll bila ada Poll aktif
        activeSock.ev.on('messages.update', async (updates) => {
            for (const { key, update } of updates || []) {
                if (!update?.pollUpdates)
                    continue;
                const pollCreation = this.messageStore.get(key?.id);
                if (!pollCreation?.message)
                    continue;
                try {
                    const votes = getAggregateVotesInPollMessage({
                        message: pollCreation.message,
                        pollUpdates: update.pollUpdates,
                    });
                    const chosen = (votes || []).find((v) => Array.isArray(v.voters) && v.voters.length > 0);
                    if (!chosen)
                        continue;
                    const voterRaw = chosen.voters[chosen.voters.length - 1] ?? key.remoteJid ?? '';
                    const altJid = key.remoteJidAlt;
                    const voterJid = this.lidMapper.resolveIncoming(voterRaw, altJid);
                    const ownPn = this.connectedMe?.id ? `${this.connectedMe.id.split(':')[0]}@s.whatsapp.net` : '';
                    if (!voterJid || voterJid === ownPn)
                        continue;
                    console.log(`[WA:POLL] from=${voterJid} option="${chosen.name}"`);
                    await this.webhook.forward('poll.vote', {
                        id: `poll_${key.id ?? 'x'}_${Date.now()}`,
                        chatId: voterJid,
                        from: voterJid,
                        fromMe: false,
                        type: 'poll_vote',
                        selectedOptions: [chosen.name],
                        body: chosen.name,
                        timestamp: Math.floor(Date.now() / 1000),
                    });
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error('[WA:POLL] Gagal dekripsi vote:', msg);
                }
            }
        });
        // Tangkap pesan masuk (Private, Grup, Native Quick Reply Button, Single Select List Drawer)
        activeSock.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify')
                return;
            for (const m of messages || []) {
                if (!m.message || m.key?.fromMe)
                    continue;
                const rawRemoteJid = m.key?.remoteJid ?? '';
                if (!rawRemoteJid || rawRemoteJid === 'status@broadcast' || rawRemoteJid.endsWith('@newsletter')) {
                    continue;
                }
                this.messageStore.remember(m);
                const keyExt = m.key;
                const isGroup = rawRemoteJid.endsWith('@g.us');
                const remoteJid = isGroup
                    ? rawRemoteJid
                    : this.lidMapper.resolveIncoming(rawRemoteJid, keyExt.remoteJidAlt ?? keyExt.senderPn);
                const rawParticipant = m.key.participant ?? '';
                const resolvedParticipant = this.lidMapper.resolveIncoming(rawParticipant, keyExt.participantAlt ?? keyExt.senderPn);
                const msgId = m.key.id ?? '';
                if (isGroup && msgId) {
                    this.groupKeys.remember(msgId, m.key);
                }
                let msgType = 'text';
                let text = '';
                let buttonId = null;
                let buttonTitle = null;
                // 1. PRIORITAS UTAMA: Parser resmi Baileys v7 untuk klik tombol & list drawer (gaya PANDAWA)
                const parsedInteractive = parseIncomingInteractive(m);
                if (parsedInteractive) {
                    msgType = parsedInteractive.msgType;
                    buttonId = parsedInteractive.buttonId;
                    buttonTitle = parsedInteractive.buttonTitle;
                    text = parsedInteractive.buttonTitle;
                }
                else {
                    const content = m.message.ephemeralMessage?.message ??
                        m.message.viewOnceMessage?.message ??
                        m.message.viewOnceMessageV2?.message ??
                        m.message;
                    if (content.protocolMessage ||
                        (content.senderKeyDistributionMessage && !content.conversation && !content.extendedTextMessage)) {
                        continue;
                    }
                    if (content.conversation) {
                        text = content.conversation;
                    }
                    else if (content.extendedTextMessage?.text) {
                        text = content.extendedTextMessage.text;
                    }
                    else if (content.imageMessage) {
                        msgType = 'image';
                        text = content.imageMessage.caption ?? '';
                    }
                    else if (content.documentMessage) {
                        msgType = 'document';
                        text = content.documentMessage.caption ?? content.documentMessage.fileName ?? '';
                    }
                    else if (content.videoMessage) {
                        msgType = 'video';
                        text = content.videoMessage.caption ?? '';
                    }
                    else if (content.audioMessage) {
                        msgType = 'audio';
                    }
                    else {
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
                console.log(`[WA:IN] ${eventName} from=${senderTarget} id=${buttonId ?? '-'} text="${text.slice(0, 60)}"`);
                await this.webhook.forward(eventName, {
                    id: msgId,
                    chatId: remoteJid,
                    from: senderTarget,
                    participant: resolvedParticipant,
                    pushName: m.pushName ?? '',
                    fromMe: false,
                    type: msgType,
                    body: text,
                    button_id: buttonId,
                    button_title: buttonTitle,
                    timestamp: Number(m.messageTimestamp ?? Math.floor(Date.now() / 1000)),
                });
            }
        });
    }
    async wakeForQr() {
        if ((this.status === 'idle' || this.status === 'disconnected') && !this.reconnecting) {
            this.consecutiveQrTimeouts = 0;
            this.reconnecting = true;
            this.init()
                .catch((e) => {
                const msg = e instanceof Error ? e.message : String(e);
                console.error('[WA Wake Error]:', msg);
            })
                .finally(() => {
                this.reconnecting = false;
            });
            for (let i = 0; i < 6 && !this.latestQrDataUrl && this.getStatus() !== 'connected'; i++) {
                await new Promise((r) => setTimeout(r, 500));
            }
        }
        return {
            status: this.status,
            qr_data_url: this.latestQrDataUrl,
            qr_raw: this.latestQrRaw,
        };
    }
    async requestPairingCode(phoneRaw) {
        const phone = String(phoneRaw || '').replace(/\D+/g, '');
        if (!phone)
            throw new Error('Nomor HP kosong.');
        if (this.status === 'connected')
            throw new Error('WhatsApp sudah terhubung.');
        if (!this.sock || this.status === 'idle' || this.status === 'disconnected') {
            this.consecutiveQrTimeouts = 0;
            await this.init();
            await new Promise((r) => setTimeout(r, 2000));
        }
        if (!this.sock)
            throw new Error('Socket WhatsApp belum siap.');
        const rawCode = await this.sock.requestPairingCode(phone);
        const formatted = String(rawCode || '').replace(/(.{4})(?=.)/g, '$1-');
        return { pairing_code: formatted || rawCode, phone };
    }
    async logoutAndReset() {
        try {
            if (this.sock)
                await this.sock.logout();
        }
        catch {
            // Abaikan bila sudah terputus
        }
        this.status = 'disconnected';
        this.latestQrRaw = null;
        this.latestQrDataUrl = null;
        this.connectedMe = null;
        fs.rmSync(this.config.authDir, { recursive: true, force: true });
        setTimeout(() => {
            this.init().catch((e) => {
                const msg = e instanceof Error ? e.message : String(e);
                console.error('[WA Reinit Error]:', msg);
            });
        }, 1500);
    }
    async sendMessage(jidInput, content) {
        if (!this.sock || this.status !== 'connected') {
            throw new Error(`WhatsApp belum terhubung (status: ${this.status}).`);
        }
        const jid = this.lidMapper.normalizeOutboundJid(jidInput);
        if (!jid)
            throw new Error('Tujuan chatId tidak valid.');
        // Untuk pesan Interactive Native Flow (gaya PANDAWA: quick_reply / single_select / cta_url / cta_copy),
        // kirim melalui `relayMessage` + wrapper `viewOnceMessage` + node `<biz>` + `<bot biz_bot="1"/>`
        // agar WA Android & iOS menampilkan tombol interaktif secara penuh (tidak disembunyikan!)
        if ('interactive' in content && content.interactive) {
            return this.sendInteractiveWithBotNodes(jid, content.interactive);
        }
        const sent = await this.sock.sendMessage(jid, content);
        if (sent)
            this.messageStore.remember(sent);
        const kind = 'list' in content
            ? 'list'
            : 'poll' in content
                ? 'poll'
                : 'text' in content
                    ? 'text'
                    : 'media';
        console.log(`[WA:OUT] kind=${kind} to=${jid} id=${sent?.key?.id ?? '-'}`);
        return sent;
    }
    /**
     * Kirim pesan Native Flow Interactive gaya PANDAWA dengan node `<biz>` + `<bot biz_bot="1"/>`
     * yang diwajibkan klien WhatsApp Android & iOS pada chat 1-on-1.
     */
    async sendInteractiveWithBotNodes(jid, interactiveOpts) {
        if (!this.sock)
            throw new Error('Socket WhatsApp tidak tersedia.');
        const activeSock = this.sock;
        const logger = pino({ level: 'warn' });
        const interactiveMsg = await buildInteractiveMessage(interactiveOpts, (media) => prepareWAMessageMedia(media, {
            upload: activeSock.waUploadToServer,
            logger,
        }), logger);
        const wrappedProto = {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2,
                    },
                    interactiveMessage: interactiveMsg,
                },
            },
        };
        const waMsg = generateWAMessageFromContent(jid, wrappedProto, {
            userJid: activeSock.user?.id ?? jid,
        });
        this.messageStore.remember(waMsg);
        const isGroup = jid.endsWith('@g.us');
        const bizNode = getBizNodeForMessage(waMsg.message) ?? {
            tag: 'biz',
            attrs: {},
            content: [
                {
                    tag: 'interactive',
                    attrs: { type: 'native_flow', v: '1' },
                    content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
                },
            ],
        };
        const additionalNodes = [bizNode];
        // Kritis untuk WhatsApp Android & iOS pada chat personal 1-on-1!
        if (!isGroup) {
            additionalNodes.push({
                tag: 'bot',
                attrs: { biz_bot: '1' },
            });
        }
        const msgId = await activeSock.relayMessage(jid, waMsg.message, {
            messageId: waMsg.key.id ?? undefined,
            additionalNodes,
        });
        console.log(`[WA:OUT] kind=interactive_bizbot to=${jid} id=${msgId || waMsg.key.id || '-'}`);
        return waMsg;
    }
    async deleteGroupMessage(groupJidInput, messageId, participantInput) {
        if (!this.sock || this.status !== 'connected') {
            throw new Error('WhatsApp belum terhubung.');
        }
        const groupJid = this.lidMapper.normalizeOutboundJid(groupJidInput);
        const storedKey = this.groupKeys.get(messageId);
        const key = storedKey ?? {
            remoteJid: groupJid,
            fromMe: false,
            id: messageId,
            participant: participantInput ? this.lidMapper.normalizeOutboundJid(participantInput) : undefined,
        };
        await this.sock.sendMessage(groupJid, { delete: key });
    }
    async kickGroupMembers(groupJidInput, participants) {
        if (!this.sock || this.status !== 'connected') {
            throw new Error('WhatsApp belum terhubung.');
        }
        const groupJid = this.lidMapper.normalizeOutboundJid(groupJidInput);
        const normalized = participants.map((p) => this.lidMapper.normalizeOutboundJid(p)).filter(Boolean);
        return this.sock.groupParticipantsUpdate(groupJid, normalized, 'remove');
    }
    async setBlockStatus(targetInput, action) {
        if (!this.sock || this.status !== 'connected') {
            throw new Error('WhatsApp belum terhubung.');
        }
        const chatId = this.lidMapper.normalizeOutboundJid(targetInput);
        await this.sock.updateBlockStatus(chatId, action);
        return chatId;
    }
    async shutdown() {
        await this.voip.destroy();
    }
}
