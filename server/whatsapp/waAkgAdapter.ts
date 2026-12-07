import type { AppConfig } from '../config.js';
import { maskSessionId, normalizePhoneE164, sha256Hex, verifyHmacSha256Signature } from '../security/crypto.js';
import { logger } from '../security/logger.js';
import type {
  GatewayHealthResult,
  NormalizedInboundWebhookEvent,
  SendMessageResult,
  WhatsAppGatewayAdapter,
} from './adapter.js';

/**
 * Adaptador real para WA-AKG (https://github.com/mrifqidaffaaditya/WA-AKG, v1.7.x).
 *
 * Endpoints confirmados no repositório WA-AKG:
 * - Autenticação: cabeçalho `X-API-Key: wag_...`
 * - Status da sessão: `GET /api/sessions/:sessionId`
 * - Ações da sessão: `POST /api/sessions/:sessionId/:action` (`start`, `stop`, `restart`, `logout`, `pair`)
 * - Envio de mensagem: `POST /api/messages/:sessionId/:jid/send` com `{ message: { text } }`
 * - Webhook assinado com: `X-Webhook-Signature: sha256=<hmac-sha256-hex>`
 */
export class WaAkgAdapter implements WhatsAppGatewayAdapter {
  readonly providerName = 'wa-akg';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly sessionId: string;
  private readonly webhookSecret: string;
  private readonly allowUnsignedInDev: boolean;
  private readonly nodeEnv: string;

  constructor(cfg: AppConfig) {
    this.baseUrl = (cfg.WAAKG_BASE_URL || '').replace(/\/+$/, '');
    this.apiKey = cfg.WAAKG_API_KEY || '';
    this.sessionId = cfg.WAAKG_SESSION_ID || '';
    this.webhookSecret = cfg.WAAKG_WEBHOOK_SECRET || '';
    this.allowUnsignedInDev = cfg.ALLOW_UNSIGNED_WEBHOOKS_IN_DEV;
    this.nodeEnv = cfg.NODE_ENV;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.sessionId);
  }

  isWebhookSecretConfigured(): boolean {
    return Boolean(this.webhookSecret && this.webhookSecret.length >= 8);
  }

  getGatewayBaseUrl(): string | null {
    return this.baseUrl || null;
  }

  getSessionIdMasked(): string | null {
    return maskSessionId(this.sessionId);
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): { valid: boolean; reason?: string } {
    const rawHeader = headers['x-webhook-signature'];
    const signature = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    if (!this.webhookSecret) {
      if (this.nodeEnv !== 'production' && this.allowUnsignedInDev) {
        return { valid: true };
      }
      return {
        valid: false,
        reason: 'WAAKG_WEBHOOK_SECRET não está configurado no servidor.',
      };
    }

    if (!signature) {
      return {
        valid: false,
        reason: 'Cabeçalho X-Webhook-Signature ausente.',
      };
    }

    const ok = verifyHmacSha256Signature(rawBody, signature, this.webhookSecret);
    return ok ? { valid: true } : { valid: false, reason: 'Assinatura HMAC-SHA256 inválida.' };
  }

  parseWebhookPayload(body: unknown): NormalizedInboundWebhookEvent {
    const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const event = String(payload.event || '');
    const sessionId = String(payload.sessionId || '');
    const timestampIso = typeof payload.timestamp === 'string' ? payload.timestamp : new Date().toISOString();
    const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;

    if (event === 'test') {
      return {
        provider: this.providerName,
        eventType: 'test',
        externalEventId: `test:${sessionId}:${timestampIso}`,
        sessionId,
        timestampIso,
        rawSummary: 'Evento de teste do WA-AKG recebido',
      };
    }

    if (event === 'connection.update') {
      const rawStatus = String(data.status || data.connection || '').toUpperCase();
      let connectionState: NormalizedInboundWebhookEvent['connectionState'] = 'UNKNOWN';
      if (rawStatus.includes('OPEN') || rawStatus.includes('CONNECTED')) connectionState = 'CONNECTED';
      else if (rawStatus.includes('CLOSE') || rawStatus.includes('DISCONNECT')) connectionState = 'DISCONNECTED';
      else if (rawStatus.includes('CONNECTING')) connectionState = 'CONNECTING';

      return {
        provider: this.providerName,
        eventType: 'connection.update',
        externalEventId: `conn:${sessionId}:${timestampIso}:${rawStatus}`,
        sessionId,
        timestampIso,
        connectionState,
        rawSummary: `connection.update:${connectionState}`,
      };
    }

    if (event === 'message.received' || event === 'message.sent') {
      const key = (data.key && typeof data.key === 'object' ? data.key : {}) as Record<string, unknown>;
      const keyId = typeof key.id === 'string' && key.id ? key.id : sha256Hex(JSON.stringify(payload)).slice(0, 24);
      const fromMe = Boolean(key.fromMe) || event === 'message.sent';
      const isGroup = Boolean(data.isGroup) || String(data.chatType || '').toUpperCase() === 'GROUP';

      // WA-AKG normalizes `data.from` and `data.receiver` to `<phone>@s.whatsapp.net`
      const rawFrom =
        typeof data.from === 'string'
          ? data.from
          : typeof key.remoteJid === 'string'
            ? key.remoteJid
            : '';
      const rawReceiver = typeof data.receiver === 'string' ? data.receiver : '';

      const fromPhoneE164 = normalizePhoneE164(rawFrom);
      const receiverPhoneE164 = rawReceiver ? normalizePhoneE164(rawReceiver) : null;
      const isSelfChat = Boolean(
        !isGroup &&
          fromMe &&
          fromPhoneE164 &&
          receiverPhoneE164 &&
          fromPhoneE164 === receiverPhoneE164
      );
      const textContent =
        typeof data.content === 'string'
          ? data.content
          : typeof data.caption === 'string'
            ? data.caption
            : null;

      return {
        provider: this.providerName,
        eventType: 'message.received',
        externalEventId: keyId,
        sessionId,
        timestampIso,
        fromPhoneE164,
        receiverPhoneE164,
        isGroup,
        fromMe,
        isSelfChat,
        messageText: textContent,
      };
    }

    return {
      provider: this.providerName,
      eventType: 'ignored',
      externalEventId: `ignored:${event}:${timestampIso}`,
      sessionId,
      timestampIso,
      rawSummary: `Evento ignorado: ${event}`,
    };
  }

  async checkHealth(): Promise<GatewayHealthResult> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        sessionStatus: 'UNCONFIGURED',
        detail: 'Variáveis WAAKG_BASE_URL, WAAKG_API_KEY e WAAKG_SESSION_ID ainda não foram configuradas.',
        guidance:
          'Configure o servidor WA-AKG, gere uma chave em Dashboard -> Settings -> API Keys (wag_...) e informe WAAKG_BASE_URL, WAAKG_API_KEY, WAAKG_SESSION_ID e WAAKG_WEBHOOK_SECRET no arquivo .env do servidor.',
        checkedAt,
      };
    }

    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(this.sessionId)}`;
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'X-API-Key': this.apiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (response.status === 401 || response.status === 403) {
        return {
          configured: true,
          reachable: true,
          sessionStatus: 'ERROR',
          detail: `WA-AKG respondeu HTTP ${response.status} (não autorizado).`,
          guidance: 'Verifique se WAAKG_API_KEY está correta e se o usuário dono da chave tem acesso à sessão informada.',
          checkedAt,
        };
      }

      if (response.status === 404) {
        return {
          configured: true,
          reachable: true,
          sessionStatus: 'DISCONNECTED',
          detail: 'Sessão configurada em WAAKG_SESSION_ID não foi encontrada no WA-AKG.',
          guidance: 'Crie a sessão no painel do WA-AKG com o mesmo identificador de WAAKG_SESSION_ID e escaneie o QR Code no painel do gateway.',
          checkedAt,
        };
      }

      if (!response.ok) {
        return {
          configured: true,
          reachable: true,
          sessionStatus: 'ERROR',
          detail: `WA-AKG retornou status HTTP ${response.status}.`,
          guidance: 'Verifique os logs do container/servidor WA-AKG e se o banco Prisma do gateway está saudável.',
          checkedAt,
        };
      }

      const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const data = (json.data && typeof json.data === 'object' ? json.data : json) as Record<string, unknown>;
      const rawState = String(data.status || (data.isConnected ? 'CONNECTED' : 'DISCONNECTED')).toUpperCase();

      if (rawState === 'CONNECTED' || data.isConnected === true) {
        return {
          configured: true,
          reachable: true,
          sessionStatus: 'CONNECTED',
          detail: 'Gateway WA-AKG acessível e sessão WhatsApp conectada.',
          guidance: null,
          checkedAt,
        };
      }

      if (rawState.includes('CONNECTING') || rawState.includes('QR')) {
        return {
          configured: true,
          reachable: true,
          sessionStatus: 'CONNECTING',
          detail: 'Sessão aguardando leitura de QR Code ou pareamento no WA-AKG.',
          guidance: 'Acesse o painel do WA-AKG para ler o QR Code ou concluir o pareamento do aparelho.',
          checkedAt,
        };
      }

      return {
        configured: true,
        reachable: true,
        sessionStatus: 'DISCONNECTED',
        detail: `Sessão no WA-AKG está desconectada (${rawState}).`,
        guidance: 'Clique em "Tentar reconectar sessão" ou reinicie a sessão no painel do WA-AKG.',
        checkedAt,
      };
    } catch (err) {
      logger.warn('WaAkgAdapter', 'Health check failed', { error: err instanceof Error ? err.message : 'unknown' });
      return {
        configured: true,
        reachable: false,
        sessionStatus: 'ERROR',
        detail: 'Não foi possível alcançar o servidor WA-AKG configurado.',
        guidance: 'Confirme se o serviço WA-AKG está em execução e acessível a partir do servidor do Conta Clara (verifique URL, porta e firewall).',
        checkedAt,
      };
    }
  }

  async sendTextMessage(phoneE164: string, text: string, quotedMessageId?: string): Promise<SendMessageResult> {
    if (!this.isConfigured()) {
      return { sent: false, error: 'WA-AKG não está configurado no servidor.' };
    }

    const jid = `${phoneE164}@s.whatsapp.net`;
    const url = `${this.baseUrl}/api/messages/${encodeURIComponent(this.sessionId)}/${encodeURIComponent(jid)}/send`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'X-API-Key': this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: { text },
          ...(quotedMessageId ? { quotedMessageId } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        return { sent: false, error: `WA-AKG retornou HTTP ${response.status} ao enviar resposta.` };
      }

      const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const data = (json.data && typeof json.data === 'object' ? json.data : {}) as Record<string, unknown>;
      const key = (data.key && typeof data.key === 'object' ? data.key : {}) as Record<string, unknown>;
      return {
        sent: true,
        externalMessageId: typeof key.id === 'string' ? key.id : undefined,
      };
    } catch (err) {
      logger.error('WaAkgAdapter', 'Failed to send message', { error: err instanceof Error ? err.message : 'unknown' });
      return { sent: false, error: 'Falha de rede ao enviar resposta pelo WA-AKG.' };
    }
  }

  async requestSessionReconnect(): Promise<{ ok: boolean; message: string; guidance?: string }> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        message: 'Gateway WA-AKG não configurado.',
        guidance: 'Preencha WAAKG_BASE_URL, WAAKG_API_KEY e WAAKG_SESSION_ID no servidor.',
      };
    }

    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(this.sessionId)}/restart`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'X-API-Key': this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        return {
          ok: false,
          message: `WA-AKG respondeu HTTP ${response.status} ao reiniciar sessão.`,
          guidance: 'Se a sessão tiver sido desconectada do aparelho, abra o painel do WA-AKG para gerar um novo QR Code.',
        };
      }

      return {
        ok: true,
        message: 'Comando de reconexão enviado ao WA-AKG. Verifique o status em alguns segundos.',
      };
    } catch {
      return {
        ok: false,
        message: 'Não foi possível contatar o servidor WA-AKG para reconectar.',
        guidance: 'Verifique se o WA-AKG está online e acessível pela rede do servidor.',
      };
    }
  }
}
