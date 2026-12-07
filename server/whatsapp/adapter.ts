/**
 * Contrato modular de adaptador de gateway WhatsApp.
 * Permite trocar WA-AKG (Baileys) por Meta WhatsApp Cloud API oficial no futuro
 * sem alterar o núcleo financeiro nem o motor de interpretação de mensagens.
 */

export interface NormalizedInboundWebhookEvent {
  provider: string;
  eventType: 'message.received' | 'connection.update' | 'test' | 'ignored';
  externalEventId: string;
  sessionId: string;
  timestampIso: string;
  fromPhoneE164?: string | null;
  receiverPhoneE164?: string | null;
  isGroup?: boolean;
  fromMe?: boolean;
  isSelfChat?: boolean;
  messageText?: string | null;
  connectionState?: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'UNKNOWN';
  rawSummary?: string;
}

export interface GatewayHealthResult {
  configured: boolean;
  reachable: boolean;
  sessionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING' | 'UNCONFIGURED' | 'ERROR';
  detail: string;
  guidance: string | null;
  checkedAt: string;
}

export interface SendMessageResult {
  sent: boolean;
  externalMessageId?: string;
  error?: string;
}

export interface WhatsAppGatewayAdapter {
  readonly providerName: string;
  isConfigured(): boolean;
  isWebhookSecretConfigured(): boolean;
  getGatewayBaseUrl(): string | null;
  getSessionIdMasked(): string | null;
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): {
    valid: boolean;
    reason?: string;
  };
  parseWebhookPayload(body: unknown): NormalizedInboundWebhookEvent;
  checkHealth(): Promise<GatewayHealthResult>;
  sendTextMessage(phoneE164: string, text: string, quotedMessageId?: string): Promise<SendMessageResult>;
  requestSessionReconnect(): Promise<{ ok: boolean; message: string; guidance?: string }>;
}
