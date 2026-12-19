/**
 * ==============================================================================
 * ILMUNA WA BOT — SIGNAL RETRY CACHE, MESSAGE STORE & @LID MAPPER (TYPED)
 * ==============================================================================
 * Menjamin ZERO "Menunggu pesan ini..." (Signal Retry Receipt `getMessage` +
 * `msgRetryCounterCache`) dan routing akurat untuk seluruh klien WA `@lid`.
 * ==============================================================================
 */

import type { CacheStore, WAMessage, WAMessageKey } from 'baileys';

export function createBoundedRetryCache(maxEntries = 1000): CacheStore {
  const map = new Map<string, unknown>();
  return {
    get<T>(key: string): T | undefined {
      return map.get(key) as T | undefined;
    },
    set<T>(key: string, value: T): void {
      map.set(key, value);
      if (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    },
    del(key: string): void {
      map.delete(key);
    },
    flushAll(): void {
      map.clear();
    },
  };
}

export class BoundedMessageStore {
  private readonly store = new Map<string, WAMessage>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    this.maxEntries = maxEntries;
  }

  remember(msg: WAMessage | undefined | null): void {
    const id = msg?.key?.id;
    if (!id || !msg?.message) return;
    this.store.set(id, msg);
    if (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
  }

  get(id: string | null | undefined): WAMessage | undefined {
    if (!id) return undefined;
    return this.store.get(id);
  }
}

export class BoundedGroupKeyStore {
  private readonly keys = new Map<string, WAMessageKey>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  remember(msgId: string, key: WAMessageKey): void {
    if (!msgId) return;
    this.keys.set(msgId, key);
    if (this.keys.size > this.maxEntries) {
      const oldest = this.keys.keys().next().value;
      if (oldest !== undefined) this.keys.delete(oldest);
    }
  }

  get(msgId: string): WAMessageKey | undefined {
    return this.keys.get(msgId);
  }
}

export class LidMapper {
  private readonly lidToPn = new Map<string, string>();
  private readonly lidDigitsToJid = new Map<string, string>();
  private readonly maxEntries: number;

  constructor(maxEntries = 2000) {
    this.maxEntries = maxEntries;
  }

  remember(lid: string | null | undefined, pnJid?: string | null): void {
    if (!lid) return;
    const cleanLid = String(lid).split(':')[0];
    if (cleanLid.endsWith('@lid')) {
      const digits = cleanLid.split('@')[0].replace(/\D+/g, '');
      if (digits) {
        this.lidDigitsToJid.set(digits, cleanLid);
        if (this.lidDigitsToJid.size > this.maxEntries) {
          const oldest = this.lidDigitsToJid.keys().next().value;
          if (oldest !== undefined) this.lidDigitsToJid.delete(oldest);
        }
      }
    }

    if (!pnJid) return;
    const cleanPn = String(pnJid).split(':')[0];
    if (cleanLid.endsWith('@lid') && cleanPn.endsWith('@s.whatsapp.net')) {
      this.lidToPn.set(cleanLid, cleanPn);
      if (this.lidToPn.size > this.maxEntries) {
        const oldest = this.lidToPn.keys().next().value;
        if (oldest !== undefined) this.lidToPn.delete(oldest);
      }
    }
  }

  resolveIncoming(rawJid: string | null | undefined, altJid?: string | null): string {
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

  normalizeOutboundJid(input: string | null | undefined): string {
    const s = String(input ?? '').trim();
    if (!s) return '';
    if (s.endsWith('@g.us')) return s;
    if (s.endsWith('@lid')) {
      const cleanLid = s.split(':')[0];
      return this.lidToPn.get(cleanLid) ?? cleanLid;
    }
    const userPart = s.split('@')[0].split(':')[0];
    const digits = userPart.replace(/\D+/g, '');
    if (!digits) return '';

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
  private readonly set = new Set<string>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  has(id: string): boolean {
    return this.set.has(id);
  }

  add(id: string): void {
    this.set.add(id);
    if (this.set.size > this.maxEntries) {
      const oldest = this.set.values().next().value;
      if (oldest !== undefined) this.set.delete(oldest);
    }
  }
}
