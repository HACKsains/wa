/**
 * ==============================================================================
 * ILMUNA ECOSYSTEM WA BOT — SHARED TYPESCRIPT DEFINITIONS
 * ==============================================================================
 * Tipe ketat untuk seluruh lapisan Baileys v7, Baileys VoIP, Interactive Native
 * Flow (gaya PANDAWA), serta integrasi SIAKAD · Margo One SSO · Ilmuna Learn.
 * ==============================================================================
 */

export type ConnectionState = 'disconnected' | 'qr_pending' | 'connected' | 'idle';

export type ButtonDeliveryMode = 'interactive_poll' | 'native_flow' | 'native_and_poll';

export interface PhpBridgeEnvJson {
  port?: number;
  session?: string;
  api_key?: string;
  webhook_url?: string;
  webhook_secret?: string;
  anti_call_enabled?: boolean;
  anti_call_voice_greeting_path?: string;
  button_mode?: ButtonDeliveryMode;
  updated_at?: string;
}

export interface BridgeConfig {
  bridgeDir: string;
  runtimeDir: string;
  authDir: string;
  port: number;
  session: string;
  apiKey: string;
  webhookUrl: string;
  webhookSecret: string;
  initialAntiCallEnabled: boolean;
  voiceGreetingPath: string;
  initialButtonMode: ButtonDeliveryMode;
}

export interface RawInteractiveButtonInput {
  id?: string;
  title?: string;
  text?: string;
  type?: 'quick_reply' | 'reply' | 'url' | 'cta_url' | 'call' | 'cta_call' | 'copy' | 'cta_copy';
  url?: string;
  merchantUrl?: string;
  phoneNumber?: string;
  code?: string;
}

export interface RawListRowInput {
  id?: string;
  rowId?: string;
  title: string;
  description?: string;
  header?: string;
}

export interface RawListSectionInput {
  title?: string;
  highlightLabel?: string;
  rows: RawListRowInput[];
}

export interface RawCarouselCardInput {
  header?: {
    title?: string;
    subtitle?: string;
    imageUrl?: string;
  };
  body?: string;
  footer?: string;
  buttons: RawInteractiveButtonInput[];
}

export interface ConnectedMeInfo {
  id?: string;
  lid?: string;
  name?: string;
}

export interface BridgeRuntimeSnapshot {
  app: 'ilmuna-wa-bridge';
  version: string;
  language: 'typescript';
  engine: string;
  interactive_mode: ButtonDeliveryMode;
  ecosystem: string[];
  voip_ready: boolean;
  session: string;
  status: ConnectionState;
  me: ConnectedMeInfo | null;
  port: number;
  anti_call_enabled: boolean;
  passenger: boolean;
  uptime_sec: number;
}

export interface PassengerGlobal {
  PhusionPassenger?: {
    configure: (opts: { autoInstall: boolean }) => void;
  };
}
