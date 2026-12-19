/**
 * ==============================================================================
 * ILMUNA WA BOT — BAILEYS-VOIP CALLER & ANTI-CALL ENGINE (TYPESCRIPT)
 * ==============================================================================
 * Menggunakan paket resmi `baileys-voip` (Rust/WASM VoIP engine + node-datachannel):
 * - Tangkap panggilan suara & video masuk via `createCallManager(sock)`
 * - Auto-reject instan di seluruh perangkat tertaut (`offer.reject()`) — 100% @lid-safe
 * - Opsional mode Voice Greeting (jawab otomatis -> putar audio -> tutup panggilan)
 * - Outbound VoIP Call 1:1 (`placeCall`) + pemutaran audio MP3/WAV via AudioPlayer
 * - Pembuatan Call Link WhatsApp (`createCallLink`)
 * - Fallback otomatis aman ke `sock.rejectCall` bila runtime tidak mendukung WASM/WebRTC
 * ==============================================================================
 */
import fs from 'node:fs';
import { AudioPlayerStatus, CallStatus, createAudioPlayer, createAudioResource, createCallManager, entersState, } from 'baileys-voip';
import { BoundedIdSet } from './stores.js';
export class VoipCallService {
    callManager = null;
    ready = false;
    antiCallEnabled;
    voiceGreetingPath;
    lidMapper;
    webhook;
    callRawFromMap = new Map();
    handledCallIds = new BoundedIdSet(250);
    rejectedCallIds = new BoundedIdSet(250);
    constructor(options) {
        this.antiCallEnabled = options.antiCallEnabled;
        this.voiceGreetingPath = options.voiceGreetingPath ?? '';
        this.lidMapper = options.lidMapper;
        this.webhook = options.webhook;
    }
    isVoipReady() {
        return this.ready && this.callManager !== null;
    }
    isAntiCallEnabled() {
        return this.antiCallEnabled;
    }
    setAntiCallEnabled(enabled) {
        this.antiCallEnabled = enabled;
        console.log(`[VOIP:CONFIG] Instant Anti-Call auto-reject = ${enabled ? 'ON' : 'OFF'}`);
    }
    rememberRawFrom(callId, rawFrom) {
        if (!callId || !rawFrom)
            return;
        this.callRawFromMap.set(callId, rawFrom);
        if (this.callRawFromMap.size > 250) {
            const oldest = this.callRawFromMap.keys().next().value;
            if (oldest !== undefined)
                this.callRawFromMap.delete(oldest);
        }
    }
    async attach(sock) {
        await this.destroy();
        try {
            const manager = createCallManager(sock);
            this.callManager = manager;
            this.ready = true;
            manager.on('error', (err) => {
                const msg = err instanceof Error ? err.message : String(err);
                console.error('[VOIP:ERR]', msg);
            });
            manager.on('missed', (callId, reason, info) => {
                console.log(`[VOIP:MISSED] id=${callId} reason=${reason} from=${info?.from ?? '-'}`);
            });
            manager.on('endedElsewhere', (callId, outcome) => {
                console.log(`[VOIP:ELSEWHERE] id=${callId} outcome=${outcome}`);
            });
            manager.on('incoming', (offer) => {
                this.handleIncomingOffer(sock, offer).catch((err) => {
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error('[VOIP:INCOMING_ERR]', msg);
                });
            });
            console.log('[VOIP] baileys-voip CallManager aktif (Rust/WASM VoIP engine siap)');
            return true;
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('[VOIP] Gagal inisialisasi baileys-voip (fallback ke event call Baileys):', msg);
            this.callManager = null;
            this.ready = false;
            this.attachFallbackCallListener(sock);
            return false;
        }
    }
    async handleIncomingOffer(sock, offer) {
        if (!offer || !offer.id)
            return;
        const callId = offer.id;
        const rawFrom = String(offer.from || offer.caller || '').trim();
        const rawCaller = String(offer.caller || offer.from || '').trim();
        const callerPn = offer.callerPn ? String(offer.callerPn).trim() : '';
        console.log(`[VOIP:INCOMING] ${offer.isVideo ? 'VIDEO' : 'VOICE'} id=${callId} caller=${callerPn || rawCaller} from=${rawFrom} group=${Boolean(offer.isGroup)} name="${offer.name ?? ''}"`);
        if (this.handledCallIds.has(callId))
            return;
        this.handledCallIds.add(callId);
        this.rememberRawFrom(callId, rawFrom);
        let rejectedNow = false;
        if (this.antiCallEnabled) {
            // Mode opsional: jika admin menyediakan file audio sapaan & panggilan voice 1:1, putar audio lalu tutup
            if (!offer.isVideo && !offer.isGroup && this.voiceGreetingPath && fs.existsSync(this.voiceGreetingPath)) {
                try {
                    const call = await offer.accept();
                    await entersState(call, CallStatus.Active, 15000);
                    const player = createAudioPlayer({ behaviors: { noSubscriber: 'stop' } });
                    call.subscribe(player);
                    player.play(createAudioResource(this.voiceGreetingPath));
                    player.on(AudioPlayerStatus.Idle, () => {
                        call.hangup().catch(() => { });
                    });
                    rejectedNow = true;
                    this.rejectedCallIds.add(callId);
                    console.log(`[VOIP:IVR] Panggilan dijawab dengan audio sapaan lalu ditutup: id=${callId}`);
                }
                catch {
                    // Fallback ke reject instan
                }
            }
            if (!rejectedNow) {
                try {
                    await offer.reject();
                    rejectedNow = true;
                    this.rejectedCallIds.add(callId);
                    console.log(`[VOIP:REJECT] Panggilan ditolak instan oleh baileys-voip: id=${callId}`);
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error('[VOIP:REJECT] offer.reject() gagal, mencoba fallback sock.rejectCall:', msg);
                    try {
                        await sock.rejectCall(callId, rawFrom);
                        rejectedNow = true;
                        this.rejectedCallIds.add(callId);
                    }
                    catch (err2) {
                        const msg2 = err2 instanceof Error ? err2.message : String(err2);
                        console.error('[VOIP:REJECT] Fallback rejectCall gagal:', msg2);
                    }
                }
            }
        }
        const callerJid = this.lidMapper.resolveIncoming(rawCaller, callerPn);
        await this.webhook.forward('call.offer', {
            call_id: callId,
            from: callerJid,
            raw_from: rawFrom,
            caller_name: offer.name ?? '',
            already_rejected: rejectedNow,
            voip_engine: 'baileys-voip',
            isVideo: Boolean(offer.isVideo),
            isGroup: Boolean(offer.isGroup),
            call_type: offer.isVideo ? 'video' : 'voice',
            timestamp: Math.floor(Date.now() / 1000),
        });
    }
    attachFallbackCallListener(sock) {
        sock.ev.on('call', async (callEvents) => {
            for (const c of callEvents || []) {
                if (!c || !c.id)
                    continue;
                if (c.status !== 'offer' && c.status !== 'ringing')
                    continue;
                if (this.handledCallIds.has(c.id))
                    continue;
                this.handledCallIds.add(c.id);
                const rawFrom = String(c.from || c.chatId || '').trim();
                this.rememberRawFrom(c.id, rawFrom);
                let rejectedNow = false;
                if (this.antiCallEnabled && rawFrom) {
                    try {
                        await sock.rejectCall(c.id, rawFrom);
                        rejectedNow = true;
                        this.rejectedCallIds.add(c.id);
                        console.log(`[WA:CALL] Auto-reject fallback berhasil: id=${c.id} from=${rawFrom}`);
                    }
                    catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        console.error(`[WA:CALL] Gagal fallback auto-reject (${rawFrom}):`, msg);
                    }
                }
                const chatAlt = c.chatId && String(c.chatId).endsWith('@s.whatsapp.net') ? c.chatId : '';
                const callerJid = this.lidMapper.resolveIncoming(rawFrom, chatAlt);
                await this.webhook.forward('call.offer', {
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
    async rejectByApi(sock, callId, fallbackFrom) {
        if (callId && this.rejectedCallIds.has(callId)) {
            return { alreadyRejected: true };
        }
        const pendingOffer = this.callManager?.ringing.get(callId);
        if (pendingOffer) {
            await pendingOffer.reject();
        }
        else {
            const targetFrom = (callId && this.callRawFromMap.get(callId)) || this.lidMapper.normalizeOutboundJid(fallbackFrom);
            await sock.rejectCall(callId, targetFrom);
        }
        if (callId)
            this.rejectedCallIds.add(callId);
        console.log(`[VOIP:CALL] Rejected via API: id=${callId}`);
        return { alreadyRejected: false };
    }
    async placeOutboundCall(target, video = false, audioPath) {
        if (!this.callManager || !this.ready) {
            throw new Error('Engine baileys-voip belum aktif.');
        }
        const jid = this.lidMapper.normalizeOutboundJid(target);
        if (!jid) {
            throw new Error('Nomor tujuan panggilan VoIP kosong atau tidak valid.');
        }
        const call = await this.callManager.place(jid, { video });
        if (audioPath && fs.existsSync(audioPath)) {
            entersState(call, CallStatus.Active, 30000)
                .then(() => {
                const player = createAudioPlayer({ behaviors: { noSubscriber: 'stop' } });
                call.subscribe(player);
                player.play(createAudioResource(audioPath));
                player.on(AudioPlayerStatus.Idle, () => {
                    call.hangup().catch(() => { });
                });
            })
                .catch(() => {
                call.hangup().catch(() => { });
            });
        }
        return { callId: call.id, to: jid, video };
    }
    async createCallLink(media = 'audio') {
        if (!this.callManager || !this.ready) {
            throw new Error('Engine baileys-voip belum aktif.');
        }
        return this.callManager.createCallLink(media);
    }
    async destroy() {
        if (this.callManager) {
            try {
                await this.callManager.destroy();
            }
            catch {
                // Ignore cleanup errors
            }
            this.callManager = null;
        }
        this.ready = false;
    }
}
