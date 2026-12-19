/**
 * ==============================================================================
 * ILMUNA WA BOT — PANDAWA-STYLE NATIVE INTERACTIVE BUILDER & PARSER (BAILEYS v7)
 * ==============================================================================
 * 100% klik tombol & menu drawer asli WhatsApp (ZERO command text manual!):
 * - `quick_reply`   : hingga 10 tombol klik cepat
 * - `single_select` : menu list drawer (seperti PANDAWA BPJS)
 * - `cta_url`       : tombol tautan Portal SIAKAD / Learn / Margo One SSO
 * - `cta_copy`      : tombol salin 1-klik (Kode OTP SSO / VA GSM / NISN)
 * - `cta_call`      : tombol panggil telepon sekolah
 * - `carousel`      : kartu geser horizontal interaktif
 * - `parseIncomingInteractive()` memakai `getInteractiveResponse()` resmi Baileys v7
 * ==============================================================================
 */

import {
  getInteractiveResponse,
  type AnyMessageContent,
  type NativeFlowButton,
  type NativeFlowListSection,
  type WAMessage,
} from 'baileys';
import type {
  RawCarouselCardInput,
  RawInteractiveButtonInput,
  RawListSectionInput,
} from './types.js';

export interface ParsedInteractiveReply {
  msgType: 'button_reply' | 'list_reply';
  buttonId: string;
  buttonTitle: string;
}

/**
 * Bangun payload Native Flow Interactive Buttons Baileys v7.
 * Sesuai aturan WhatsApp: `quick_reply` (maks 10) dan `cta_*` (maks 3) TIDAK
 * boleh dicampur dalam satu pesan yang sama agar selalu ter-render sempurna.
 */
export function buildNativeButtonsPayloads(
  header: string | null | undefined,
  body: string | null | undefined,
  rawButtons: RawInteractiveButtonInput[] | undefined,
  footer: string | null | undefined
): AnyMessageContent[] {
  const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
  const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan melalui tombol di bawah ini:';
  const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;

  const quickButtons: NativeFlowButton[] = [];
  const ctaButtons: NativeFlowButton[] = [];

  for (const [idx, btn] of (Array.isArray(rawButtons) ? rawButtons : []).entries()) {
    if (!btn || typeof btn !== 'object') continue;
    const label = String(btn.title ?? btn.text ?? '').trim();
    if (!label) continue;

    if (btn.type === 'url' || btn.type === 'cta_url' || btn.url) {
      if (btn.url && ctaButtons.length < 3) {
        ctaButtons.push({
          type: 'cta_url',
          text: label.slice(0, 24),
          url: String(btn.url).trim(),
          ...(btn.merchantUrl ? { merchantUrl: String(btn.merchantUrl).trim() } : {}),
        });
      }
    } else if (btn.type === 'copy' || btn.type === 'cta_copy' || btn.code) {
      if (btn.code && ctaButtons.length < 3) {
        ctaButtons.push({
          type: 'cta_copy',
          text: label.slice(0, 24),
          code: String(btn.code).trim(),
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
    } else if (quickButtons.length < 10) {
      quickButtons.push({
        type: 'quick_reply',
        id: String(btn.id ?? `BTN_${idx + 1}`).trim(),
        text: label.slice(0, 24),
      });
    }
  }

  const payloads: AnyMessageContent[] = [];

  if (quickButtons.length > 0) {
    payloads.push({
      interactive: {
        ...(cleanHeader ? { header: cleanHeader } : {}),
        body: cleanBody,
        ...(cleanFooter ? { footer: cleanFooter } : {}),
        nativeFlow: { buttons: quickButtons },
      },
    });
  }

  if (ctaButtons.length > 0) {
    payloads.push({
      interactive: {
        ...(quickButtons.length === 0 && cleanHeader ? { header: cleanHeader } : {}),
        body: quickButtons.length === 0 ? cleanBody : 'Tekan tombol aksi cepat di bawah ini:',
        ...(cleanFooter ? { footer: cleanFooter } : {}),
        nativeFlow: { buttons: ctaButtons },
      },
    });
  }

  if (payloads.length === 0) {
    payloads.push({ text: cleanBody });
  }

  return payloads;
}

/**
 * Bangun payload Native Flow `single_select` List Sheet (menu drawer gaya PANDAWA)
 */
export function buildNativeListPayload(
  header: string | null | undefined,
  body: string | null | undefined,
  buttonLabel: string | null | undefined,
  rawSections: RawListSectionInput[] | undefined,
  footer: string | null | undefined
): AnyMessageContent {
  const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
  const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan melalui daftar menu di bawah:';
  const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;
  const triggerTitle = String(buttonLabel ?? '📋 Pilih Layanan').trim().slice(0, 24);

  const sections: NativeFlowListSection[] = [];
  for (const sec of Array.isArray(rawSections) ? rawSections : []) {
    if (!sec || !Array.isArray(sec.rows)) continue;
    const rows = [];
    for (const [rIdx, row] of sec.rows.entries()) {
      if (!row || !row.title) continue;
      rows.push({
        id: String(row.id ?? row.rowId ?? `ROW_${rIdx + 1}`).trim(),
        title: String(row.title).trim().slice(0, 24),
        description: row.description ? String(row.description).trim().slice(0, 72) : '',
        ...(row.header ? { header: String(row.header).trim().slice(0, 24) } : {}),
      });
    }
    if (rows.length > 0) {
      sections.push({
        title: String(sec.title ?? 'Daftar Layanan').trim().slice(0, 24),
        ...(sec.highlightLabel ? { highlightLabel: String(sec.highlightLabel).trim().slice(0, 20) } : {}),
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

/**
 * Bangun tombol khusus salin cepat `cta_copy` (untuk OTP Margo One SSO / Virtual Account GSM / NISN)
 */
export function buildCtaCopyPayload(
  header: string | null | undefined,
  body: string,
  buttonText: string,
  code: string,
  footer: string | null | undefined
): AnyMessageContent {
  const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
  const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;

  return {
    interactive: {
      ...(cleanHeader ? { header: cleanHeader } : {}),
      body: String(body || '').trim(),
      ...(cleanFooter ? { footer: cleanFooter } : {}),
      nativeFlow: {
        buttons: [
          {
            type: 'cta_copy',
            text: String(buttonText || '📋 Salin Kode').trim().slice(0, 24),
            code: String(code || '').trim(),
          },
        ],
      },
    },
  };
}

/**
 * Bangun Carousel kartu geser horizontal (untuk showcase portal Learn / SIAKAD / SSO)
 */
export function buildCarouselPayload(
  body: string,
  footer: string | null | undefined,
  rawCards: RawCarouselCardInput[]
): AnyMessageContent {
  const cards = (Array.isArray(rawCards) ? rawCards : [])
    .filter((c) => Boolean(c?.header?.imageUrl))
    .slice(0, 10)
    .map((c) => {
      const buttons: NativeFlowButton[] = (Array.isArray(c.buttons) ? c.buttons : [])
        .slice(0, 2)
        .map((b, idx): NativeFlowButton => {
          if (b.url || b.type === 'url' || b.type === 'cta_url') {
            return {
              type: 'cta_url',
              text: String(b.title ?? b.text ?? 'Buka').slice(0, 24),
              url: String(b.url ?? ''),
            };
          }
          return {
            type: 'quick_reply',
            id: String(b.id ?? `CARD_BTN_${idx + 1}`),
            text: String(b.title ?? b.text ?? 'Pilih').slice(0, 24),
          };
        });

      return {
        header: {
          title: c.header?.title,
          subtitle: c.header?.subtitle,
          image: { url: String(c.header?.imageUrl ?? '') },
        },
        body: c.body,
        footer: c.footer,
        buttons,
      };
    });

  if (cards.length === 0) {
    return { text: body };
  }

  return {
    interactive: {
      body,
      ...(footer ? { footer } : {}),
      carousel: { cards },
    },
  };
}

/**
 * Ekstrak respon klik tombol / list drawer dari pesan masuk via `getInteractiveResponse()` Baileys v7
 */
export function parseIncomingInteractive(msg: WAMessage): ParsedInteractiveReply | null {
  const ir = getInteractiveResponse(msg);
  if (!ir) return null;

  if (ir.type === 'list') {
    return {
      msgType: 'list_reply',
      buttonId: String(ir.id ?? ''),
      buttonTitle: String(ir.title ?? ir.id ?? ''),
    };
  }

  if (ir.type === 'native_flow') {
    const paramId =
      ir.params && typeof ir.params === 'object' && 'id' in ir.params
        ? String((ir.params as Record<string, unknown>).id ?? '')
        : '';
    const resolvedId = String(ir.id ?? paramId ?? '');
    return {
      msgType: ir.name === 'single_select' || resolvedId !== '' ? 'list_reply' : 'button_reply',
      buttonId: resolvedId,
      buttonTitle: String(ir.text || resolvedId),
    };
  }

  // `buttons` & `template` (termasuk seluruh klik `quick_reply` nativeFlow!)
  return {
    msgType: 'button_reply',
    buttonId: String(ir.id ?? ''),
    buttonTitle: String(ir.text || ir.id || ''),
  };
}
