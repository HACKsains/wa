/**
 * ==============================================================================
 * ILMUNA WA BOT — SIGNAL RETRY CACHE, MESSAGE STORE & @LID MAPPER (TYPED)
 * ==============================================================================
 * Menjamin ZERO "Menunggu pesan ini..." (Signal Retry Receipt `getMessage` +
 * `msgRetryCounterCache`) dan routing akurat untuk seluruh klien WA `@lid`.
 * ==============================================================================
 */
export function createBoundedRetryCache(maxEntries = 1000) {
    const map = new Map();
    return {
        get(key) {
            return map.get(key);
        },
        set(key, value) {
            map.set(key, value);
            if (map.size > maxEntries) {
                const oldest = map.keys().next().value;
                if (oldest !== undefined)
                    map.delete(oldest);
            }
        },
        del(key) {
            map.delete(key);
        },
        flushAll() {
            map.clear();
        },
    };
}
export class BoundedMessageStore {
    store = new Map();
    maxEntries;
    constructor(maxEntries = 1000) {
        this.maxEntries = maxEntries;
    }
    remember(msg) {
        const id = msg?.key?.id;
        if (!id || !msg?.message)
            return;
        this.store.set(id, msg);
        if (this.store.size > this.maxEntries) {
            const oldest = this.store.keys().next().value;
            if (oldest !== undefined)
                this.store.delete(oldest);
        }
    }
    get(id) {
        if (!id)
            return undefined;
        return this.store.get(id);
    }
}
export class BoundedGroupKeyStore {
    keys = new Map();
    maxEntries;
    constructor(maxEntries = 500) {
        this.maxEntries = maxEntries;
    }
    remember(msgId, key) {
        if (!msgId)
            return;
        this.keys.set(msgId, key);
        if (this.keys.size > this.maxEntries) {
            const oldest = this.keys.keys().next().value;
            if (oldest !== undefined)
                this.keys.delete(oldest);
        }
    }
    get(msgId) {
        return this.keys.get(msgId);
    }
}
export class LidMapper {
    lidToPn = new Map();
    lidDigitsToJid = new Map();
    maxEntries;
    constructor(maxEntries = 2000) {
        this.maxEntries = maxEntries;
    }
    remember(lid, pnJid) {
        if (!lid)
            return;
        const cleanLid = String(lid).split(':')[0];
        if (cleanLid.endsWith('@lid')) {
            const digits = cleanLid.split('@')[0].replace(/\D+/g, '');
            if (digits) {
                this.lidDigitsToJid.set(digits, cleanLid);
                if (this.lidDigitsToJid.size > this.maxEntries) {
                    const oldest = this.lidDigitsToJid.keys().next().value;
                    if (oldest !== undefined)
                        this.lidDigitsToJid.delete(oldest);
                }
            }
        }
        if (!pnJid)
            return;
        const cleanPn = String(pnJid).split(':')[0];
        if (cleanLid.endsWith('@lid') && cleanPn.endsWith('@s.whatsapp.net')) {
            this.lidToPn.set(cleanLid, cleanPn);
            if (this.lidToPn.size > this.maxEntries) {
                const oldest = this.lidToPn.keys().next().value;
                if (oldest !== undefined)
                    this.lidToPn.delete(oldest);
            }
        }
    }
    resolveIncoming(rawJid, altJid) {
        const raw = String(rawJid ?? '').trim();
        const alt = String(altJid ?? '').trim();
        if (raw.endsWith('@lid')) {
            this.remember(raw, alt.endsWith('@s.whatsapp.net') ? alt : null);
        }
        if (alt.endsWith('@s.whatsapp.net')) {
            return alt.split(':')[0];
        }
        if (raw.endsWith('@lid')) {
            const baseLid = raw.split(':')[0];
            return this.lidToPn.get(baseLid) ?? this.lidToPn.get(raw) ?? baseLid;
        }
        return raw ? raw.split(':')[0] : '';
    }
    normalizeOutboundJid(input) {
        const s = String(input ?? '').trim();
        if (!s)
            return '';
        if (s.endsWith('@g.us'))
            return s;
        if (s.endsWith('@lid')) {
            const cleanLid = s.split(':')[0];
            return this.lidToPn.get(cleanLid) ?? cleanLid;
        }
        const userPart = s.split('@')[0].split(':')[0];
        const digits = userPart.replace(/\D+/g, '');
        if (!digits)
            return '';
        // Jika PHP menormalisasi @lid tanpa PN menjadi `<lid>@s.whatsapp.net`, kembalikan ke JID asli
        const knownLid = this.lidDigitsToJid.get(digits);
        if (knownLid) {
            return this.lidToPn.get(knownLid) ?? knownLid;
        }
        if (s.endsWith('@s.whatsapp.net') || s.endsWith('@c.us')) {
            return `${digits}@s.whatsapp.net`;
        }
        const e164 = digits.startsWith('0')
            ? `62${digits.slice(1)}`
            : digits.startsWith('8')
                ? `62${digits}`
                : digits;
        return `${e164}@s.whatsapp.net`;
    }
}
export class BoundedIdSet {
    set = new Set();
    maxEntries;
    constructor(maxEntries = 200) {
        this.maxEntries = maxEntries;
    }
    has(id) {
        return this.set.has(id);
    }
    add(id) {
        this.set.add(id);
        if (this.set.size > this.maxEntries) {
            const oldest = this.set.values().next().value;
            if (oldest !== undefined)
                this.set.delete(oldest);
        }
    }
}
