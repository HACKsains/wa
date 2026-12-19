/**
 * ==============================================================================
 * ILMUNA WA BOT — TYPED CONFIGURATION LOADER
 * ==============================================================================
 * Urutan prioritas:
 * 1. Environment Variables (cPanel Setup Node.js App / BridgeManager.php)
 * 2. bridge/runtime/bridge.env.json (disinkronkan otomatis oleh PHP/MySQL)
 * 3. Default produksi ekosistem Ilmuna (wa.ilmuna.my.id)
 * ==============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BridgeConfig, ButtonDeliveryMode, PhpBridgeEnvJson } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// dist/config.js -> parent adalah direktori `bridge/`
const BRIDGE_DIR = path.resolve(__dirname, '..');
const RUNTIME_DIR = path.join(BRIDGE_DIR, 'runtime');
const ENV_JSON_FILE = path.join(RUNTIME_DIR, 'bridge.env.json');

function loadPhpBridgeConfig(): PhpBridgeEnvJson {
  try {
    if (fs.existsSync(ENV_JSON_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ENV_JSON_FILE, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object') {
        return parsed as PhpBridgeEnvJson;
      }
    }
  } catch {
    // Abaikan jika JSON sementara belum siap
  }
  return {};
}

function pickNonEmpty(...values: Array<string | number | undefined | null>): string {
  for (const v of values) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== '') return s;
  }
  return '';
}

export function loadBridgeConfig(): BridgeConfig {
  const phpCfg = loadPhpBridgeConfig();
  const isWindows = process.platform === 'win32';
  const defaultWebhookUrl = isWindows
    ? 'http://localhost/wa%20bot/webhook.php'
    : 'https://wa.ilmuna.my.id/webhook.php';

  const portRaw = pickNonEmpty(process.env.BRIDGE_PORT, phpCfg.port, 38421);
  const port = Number.parseInt(portRaw, 10) || 38421;
  const session = pickNonEmpty(process.env.BRIDGE_SESSION, phpCfg.session, 'ilmuna_main');
  const apiKey = pickNonEmpty(process.env.BRIDGE_API_KEY, phpCfg.api_key);
  const webhookUrl = pickNonEmpty(process.env.BRIDGE_WEBHOOK_URL, phpCfg.webhook_url, defaultWebhookUrl);
  const webhookSecret = pickNonEmpty(
    process.env.BRIDGE_WEBHOOK_SECRET,
    phpCfg.webhook_secret,
    'ilmuna_md_webhook_secret_2026'
  );

  const initialAntiCallEnabled = process.env.BRIDGE_ANTI_CALL !== undefined && process.env.BRIDGE_ANTI_CALL !== ''
    ? process.env.BRIDGE_ANTI_CALL !== '0'
    : (phpCfg.anti_call_enabled !== undefined ? Boolean(phpCfg.anti_call_enabled) : true);

  const voiceGreetingPath = pickNonEmpty(
    process.env.BRIDGE_VOIP_GREETING_AUDIO,
    phpCfg.anti_call_voice_greeting_path
  );

  const rawButtonMode = pickNonEmpty(
    process.env.BRIDGE_BUTTON_MODE,
    phpCfg.button_mode,
    'interactive_poll'
  ).toLowerCase();
  const initialButtonMode: ButtonDeliveryMode =
    rawButtonMode === 'native_flow' || rawButtonMode === 'native_and_poll'
      ? rawButtonMode
      : 'interactive_poll';

  return {
    bridgeDir: BRIDGE_DIR,
    runtimeDir: RUNTIME_DIR,
    authDir: path.join(BRIDGE_DIR, 'auth_info', session),
    port,
    session,
    apiKey,
    webhookUrl,
    webhookSecret,
    initialAntiCallEnabled,
    voiceGreetingPath,
    initialButtonMode,
  };
}
