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
import crypto from 'node:crypto';
import { getInteractiveResponse, } from 'baileys';
/**
 * Bangun payload Native Flow Interactive Buttons Baileys v7.
 * Sesuai aturan WhatsApp: `quick_reply` (maks 10) dan `cta_*` (maks 3) TIDAK
 * boleh dicampur dalam satu pesan yang sama agar selalu ter-render sempurna.
 */
export function buildNativeButtonsPayloads(header, body, rawButtons, footer) {
    const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
    const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan melalui tombol di bawah ini:';
    const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;
    const quickButtons = [];
    const ctaButtons = [];
    for (const [idx, btn] of (Array.isArray(rawButtons) ? rawButtons : []).entries()) {
        if (!btn || typeof btn !== 'object')
            continue;
        const label = String(btn.title ?? btn.text ?? '').trim();
        if (!label)
            continue;
        if (btn.type === 'url' || btn.type === 'cta_url' || btn.url) {
            if (btn.url && ctaButtons.length < 3) {
                ctaButtons.push({
                    type: 'cta_url',
                    text: label.slice(0, 24),
                    url: String(btn.url).trim(),
                    ...(btn.merchantUrl ? { merchantUrl: String(btn.merchantUrl).trim() } : {}),
                });
            }
        }
        else if (btn.type === 'copy' || btn.type === 'cta_copy' || btn.code) {
            if (btn.code && ctaButtons.length < 3) {
                ctaButtons.push({
                    type: 'cta_copy',
                    text: label.slice(0, 24),
                    code: String(btn.code).trim(),
                });
            }
        }
        else if (btn.type === 'call' || btn.type === 'cta_call') {
            if (btn.phoneNumber && ctaButtons.length < 3) {
                ctaButtons.push({
                    type: 'cta_call',
                    text: label.slice(0, 24),
                    phoneNumber: String(btn.phoneNumber).trim(),
                });
            }
        }
        else if (quickButtons.length < 10) {
            quickButtons.push({
                type: 'quick_reply',
                id: String(btn.id ?? `BTN_${idx + 1}`).trim(),
                text: label.slice(0, 24),
            });
        }
    }
    const payloads = [];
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
export function buildNativeListPayload(header, body, buttonLabel, rawSections, footer) {
    const cleanHeader = header && String(header).trim() !== '' ? { title: String(header).trim() } : undefined;
    const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan melalui daftar menu di bawah:';
    const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : undefined;
    const triggerTitle = String(buttonLabel ?? '📋 Pilih Layanan').trim().slice(0, 24);
    const sections = [];
    for (const sec of Array.isArray(rawSections) ? rawSections : []) {
        if (!sec || !Array.isArray(sec.rows))
            continue;
        const rows = [];
        for (const [rIdx, row] of sec.rows.entries()) {
            if (!row || !row.title)
                continue;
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
export function buildCtaCopyPayload(header, body, buttonText, code, footer) {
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
export function buildCarouselPayload(body, footer, rawCards) {
    const cards = (Array.isArray(rawCards) ? rawCards : [])
        .filter((c) => Boolean(c?.header?.imageUrl))
        .slice(0, 10)
        .map((c) => {
        const buttons = (Array.isArray(c.buttons) ? c.buttons : [])
            .slice(0, 2)
            .map((b, idx) => {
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
 * Normalisasi opsi Poll WhatsApp: unik, tidak kosong, panjang maks 100 karakter,
 * dan minimal 2 opsi (syarat wajib protokol Poll WhatsApp!).
 */
function ensureValidPollOptions(rawOptions) {
    const seen = new Set();
    const unique = [];
    for (const item of rawOptions) {
        const clean = String(item ?? '').trim().slice(0, 100);
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        unique.push(clean);
        if (unique.length >= 12)
            break;
    }
    if (unique.length === 1) {
        const fallbackOpt = unique[0].toLowerCase().includes('menu utama') ? '📞 Hubungi Admin' : '📋 Menu Utama';
        if (!seen.has(fallbackOpt.toLowerCase())) {
            unique.push(fallbackOpt);
        }
    }
    return unique;
}
/**
 * Bangun payload Menu Klik Native Poll WhatsApp (100% tampil & 1-klik di SEMUA Android, iOS, Desktop, & Web,
 * ZERO ketik perintah manual!). Jika terdapat tombol CTA (URL/Salin Kode/Telepon), langsung format rapi
 * sehingga pengguna dapat klik tautan / salin kode 1-tap tanpa hilang di WA Android/iOS.
 */
export function buildPollButtonsPayloads(header, body, rawButtons, footer) {
    const cleanHeader = header && String(header).trim() !== '' ? String(header).trim() : '';
    const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan di bawah ini:';
    const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : '';
    const quickLabels = [];
    const ctaLines = [];
    for (const btn of Array.isArray(rawButtons) ? rawButtons : []) {
        if (!btn || typeof btn !== 'object')
            continue;
        const label = String(btn.title ?? btn.text ?? '').trim();
        if (!label)
            continue;
        if (btn.type === 'url' || btn.type === 'cta_url' || btn.url) {
            const url = String(btn.url ?? '').trim();
            if (url)
                ctaLines.push(`🔗 *${label}:*\n${url}`);
        }
        else if (btn.type === 'copy' || btn.type === 'cta_copy' || btn.code) {
            const code = String(btn.code ?? '').trim();
            if (code)
                ctaLines.push(`📋 *${label}:* \`${code}\``);
        }
        else if (btn.type === 'call' || btn.type === 'cta_call') {
            const phone = String(btn.phoneNumber ?? '').trim();
            if (phone)
                ctaLines.push(`📞 *${label}:* ${phone}`);
        }
        else {
            quickLabels.push(label);
        }
    }
    const payloads = [];
    const fullTextParts = [];
    if (cleanHeader)
        fullTextParts.push(`*${cleanHeader}*`);
    fullTextParts.push(cleanBody);
    if (ctaLines.length > 0)
        fullTextParts.push(ctaLines.join('\n\n'));
    if (cleanFooter)
        fullTextParts.push(`_${cleanFooter}_`);
    const fullFormattedText = fullTextParts.join('\n\n');
    const pollOptions = ensureValidPollOptions(quickLabels);
    if (pollOptions.length >= 2) {
        // Jika hanya quick-reply (tanpa link CTA) & total teks muat dalam judul Poll (<= 240 karakter),
        // kirim 1 gelembung Native Poll yang sangat bersih & ringkas!
        const compactTitle = cleanHeader ? `${cleanHeader}\n${cleanBody}` : cleanBody;
        if (ctaLines.length === 0 && compactTitle.length <= 240) {
            payloads.push({
                poll: {
                    name: compactTitle,
                    values: pollOptions,
                    selectableCount: 1,
                    messageSecret: crypto.randomBytes(32),
                },
            });
        }
        else {
            payloads.push({ text: fullFormattedText });
            payloads.push({
                poll: {
                    name: '👇 Ketuk salah satu layanan di bawah ini:',
                    values: pollOptions,
                    selectableCount: 1,
                    messageSecret: crypto.randomBytes(32),
                },
            });
        }
    }
    else {
        payloads.push({ text: fullFormattedText });
    }
    return payloads;
}
/**
 * Bangun payload Menu Daftar Layanan berbasis Native Poll (1-klik untuk seluruh menu Learn · SIAKAD · SSO)
 */
export function buildPollListPayloads(header, body, buttonLabel, rawSections, footer) {
    const cleanHeader = header && String(header).trim() !== '' ? String(header).trim() : '';
    const cleanBody = String(body ?? '').trim() || 'Silakan pilih layanan melalui menu di bawah ini:';
    const cleanFooter = footer && String(footer).trim() !== '' ? String(footer).trim() : '';
    const cleanTrigger = String(buttonLabel ?? '📋 Pilih Layanan').trim();
    const rowTitles = [];
    for (const sec of Array.isArray(rawSections) ? rawSections : []) {
        if (!sec || !Array.isArray(sec.rows))
            continue;
        for (const row of sec.rows) {
            if (!row || !row.title)
                continue;
            rowTitles.push(String(row.title).trim());
        }
    }
    const pollOptions = ensureValidPollOptions(rowTitles);
    if (pollOptions.length < 2) {
        return [{ text: cleanHeader ? `*${cleanHeader}*\n\n${cleanBody}` : cleanBody }];
    }
    const compactTitle = cleanHeader ? `${cleanHeader}\n${cleanBody}` : cleanBody;
    if (compactTitle.length <= 240) {
        return [
            {
                poll: {
                    name: compactTitle,
                    values: pollOptions,
                    selectableCount: 1,
                    messageSecret: crypto.randomBytes(32),
                },
            },
        ];
    }
    const textParts = [];
    if (cleanHeader)
        textParts.push(`*${cleanHeader}*`);
    textParts.push(cleanBody);
    if (cleanFooter)
        textParts.push(`_${cleanFooter}_`);
    return [
        { text: textParts.join('\n\n') },
        {
            poll: {
                name: `👇 ${cleanTrigger} (ketuk langsung):`,
                values: pollOptions,
                selectableCount: 1,
                messageSecret: crypto.randomBytes(32),
            },
        },
    ];
}
/**
 * Bangun teks salin cepat (OTP / VA GSM / NISN) untuk mode `interactive_poll` atau fallback CTA Copy
 */
export function buildCtaCopyFallbackText(header, body, buttonText, code, footer) {
    const parts = [];
    if (header && String(header).trim() !== '')
        parts.push(`*${String(header).trim()}*`);
    if (String(body || '').trim() !== '')
        parts.push(String(body).trim());
    parts.push(`📋 *${String(buttonText || 'Salin Kode').trim()}:*\n\`${String(code || '').trim()}\``);
    if (footer && String(footer).trim() !== '')
        parts.push(`_${String(footer).trim()}_`);
    return { text: parts.join('\n\n') };
}
/**
 * Ekstrak respon klik tombol / list drawer dari pesan masuk via `getInteractiveResponse()` Baileys v7
 */
export function parseIncomingInteractive(msg) {
    const ir = getInteractiveResponse(msg);
    if (!ir)
        return null;
    if (ir.type === 'list') {
        return {
            msgType: 'list_reply',
            buttonId: String(ir.id ?? ''),
            buttonTitle: String(ir.title ?? ir.id ?? ''),
        };
    }
    if (ir.type === 'native_flow') {
        const paramId = ir.params && typeof ir.params === 'object' && 'id' in ir.params
            ? String(ir.params.id ?? '')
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
