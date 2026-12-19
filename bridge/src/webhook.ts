/**
 * ==============================================================================
 * ILMUNA WA BOT — SIGNED HMAC-SHA256 WEBHOOK FORWARDER (TS -> PHP)
 * ==============================================================================
 * Meneruskan event pesan, tombol/list interaktif, panggilan VoIP, & status
 * koneksi secara aman ke `webhook.php` (dilindungi HMAC-SHA256 + Guardian Dome).
 * ==============================================================================
 */

import crypto from 'node:crypto';
import type { BridgeConfig } from './types.js';

interface WebhookPhpResultItem {
  route_target?: string;
  status?: string;
  detail?: {
    transport?: { error?: string };
    send_result?: { error?: string };
    reply_result?: { error?: string };
  };
}

interface WebhookPhpResponse {
  data?: {
    results?: WebhookPhpResultItem[];
  };
}

export class WebhookForwarder {
  private readonly webhookUrl: string;
  private readonly webhookSecret: string;
  private readonly session: string;

  constructor(config: Pick<BridgeConfig, 'webhookUrl' | 'webhookSecret' | 'session'>) {
    this.webhookUrl = config.webhookUrl;
    this.webhookSecret = config.webhookSecret;
    this.session = config.session;
  }

  async forward(eventName: string, payloadObj: Record<string, unknown>): Promise<void> {
    if (!this.webhookUrl) return;

    const body = JSON.stringify({
      id: `${eventName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      event: eventName,
      session: this.session,
      payload: payloadObj,
    });

    const sig = 'sha256=' + crypto.createHmac('sha256', this.webhookSecret).update(body).digest('hex');

    try {
      const res = await fetch(this.webhookUrl, {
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
        return;
      }

      if (eventName !== 'session.status') {
        let summary = 'ok';
        try {
          const parsed = JSON.parse(resText) as WebhookPhpResponse;
          const firstRes = parsed?.data?.results?.[0];
          if (firstRes) {
            summary = `${firstRes.route_target ?? ''}:${firstRes.status ?? 'ok'}`;
            const sendErr =
              firstRes.detail?.transport?.error ??
              firstRes.detail?.send_result?.error ??
              firstRes.detail?.reply_result?.error;
            if (sendErr) {
              summary += ` (err: ${sendErr})`;
            }
          }
        } catch {
          // Non-JSON response ignored
        }
        console.log(`[Webhook] OK ${eventName} -> ${summary}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Webhook] Gagal kirim ${eventName} ke ${this.webhookUrl}:`, msg);
    }
  }
}
