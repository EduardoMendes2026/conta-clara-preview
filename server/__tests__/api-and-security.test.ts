import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../db/database.js';
import { loadConfig } from '../config.js';
import { createApp } from '../app.js';
import { WaAkgAdapter } from '../whatsapp/waAkgAdapter.js';

function createTestHarness() {
  const db = createDatabase(':memory:');
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_PATH: ':memory:',
    WAAKG_WEBHOOK_SECRET: 'test-webhook-secret-32-chars-minimum',
    WAAKG_BASE_URL: '',
    WAAKG_API_KEY: '',
    WAAKG_SESSION_ID: '',
  });
  const adapter = new WaAkgAdapter(cfg);
  const app = createApp({ db, config: cfg, whatsappAdapter: adapter });
  return { db, cfg, app };
}

function signWebhookBody(body: object, secret: string) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return { raw, signature: `sha256=${sig}` };
}

describe('Conta Clara API, segurança, isolamento e webhook WA-AKG', () => {
  it('protege mutações com CSRF e isola estritamente os dados entre usuários', async () => {
    const { app } = createTestHarness();

    // User A
    const regA = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Alice Teste', email: 'alice@example.com', password: 'Password123!' });
    expect(regA.status).toBe(201);
    const cookieA = regA.headers['set-cookie'];
    const csrfA = regA.body.csrfToken as string;

    // Missing CSRF token must be rejected with 403
    const noCsrf = await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieA)
      .send({
        type: 'EXPENSE',
        amountCents: 15000,
        description: 'Teste sem CSRF',
        occurredOn: '2026-12-03',
      });
    expect(noCsrf.status).toBe(403);

    // Valid creation for User A (with 3 installments)
    const createTx = await request(app)
      .post('/api/transactions')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .send({
        type: 'EXPENSE',
        amountCents: 10000, // R$ 100,00 / 3 = 33,34 + 33,33 + 33,33 (zero cent drift!)
        description: 'Compra parcelada',
        occurredOn: '2026-12-03',
        installments: 3,
      });
    expect(createTx.status).toBe(201);
    expect(createTx.body.transactions).toHaveLength(3);
    const sum = createTx.body.transactions.reduce((acc: number, t: { amountCents: number }) => acc + t.amountCents, 0);
    expect(sum).toBe(10000);
    const txIdA = createTx.body.transaction.id as string;

    // User B
    const regB = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Bruno Teste', email: 'bruno@example.com', password: 'Password123!' });
    expect(regB.status).toBe(201);
    const cookieB = regB.headers['set-cookie'];
    const csrfB = regB.body.csrfToken as string;

    // User B cannot see, update, or delete User A's transaction
    const listB = await request(app).get('/api/transactions').set('Cookie', cookieB);
    expect(listB.status).toBe(200);
    expect(listB.body.transactions).toHaveLength(0);

    const patchB = await request(app)
      .patch(`/api/transactions/${txIdA}`)
      .set('Cookie', cookieB)
      .set('X-CSRF-Token', csrfB)
      .send({ amountCents: 999 });
    expect(patchB.status).toBe(404);

    const delB = await request(app)
      .delete(`/api/transactions/${txIdA}`)
      .set('Cookie', cookieB)
      .set('X-CSRF-Token', csrfB);
    expect(delB.status).toBe(404);
  });

  it('valida assinatura HMAC-SHA256 do WA-AKG, rejeita replay e executa fluxo completo idempotente', async () => {
    const { app, cfg } = createTestHarness();
    const secret = cfg.WAAKG_WEBHOOK_SECRET;

    // Register user and create Nubank account
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Carla Teste', email: 'carla@example.com', password: 'Password123!' });
    const cookie = reg.headers['set-cookie'];
    const csrf = reg.body.csrfToken as string;

    await request(app)
      .post('/api/accounts')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Cartão Nubank', type: 'CREDIT_CARD', institution: 'Nubank', initialBalanceCents: 0 });

    // Start WhatsApp phone linking
    const linkRes = await request(app)
      .post('/api/whatsapp/link/start')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ phone: '(11) 98888-7777' });
    expect(linkRes.status).toBe(200);
    const code = linkRes.body.verificationCode as string;

    // 1. Reject invalid HMAC signature
    const badSig = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('X-Webhook-Signature', 'sha256=' + '0'.repeat(64))
      .send({ event: 'test', sessionId: 'main', timestamp: new Date().toISOString(), data: {} });
    expect(badSig.status).toBe(401);

    // 2. Reject expired timestamp (replay protection)
    const oldPayload = {
      event: 'test',
      sessionId: 'main',
      timestamp: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      data: {},
    };
    const signedOld = signWebhookBody(oldPayload, secret);
    const replayRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedOld.signature)
      .send(signedOld.raw);
    expect(replayRes.status).toBe(400);

    // 3. Reject unauthorized phone number before verification
    const unauthPayload = {
      event: 'message.received',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'evt-unauth-1', remoteJid: '5511900001111@s.whatsapp.net', fromMe: false },
        from: '5511900001111@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: 'Gastei 500 no mercado',
      },
    };
    const signedUnauth = signWebhookBody(unauthPayload, secret);
    const unauthRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedUnauth.signature)
      .send(signedUnauth.raw);
    expect(unauthRes.status).toBe(200);
    expect(unauthRes.body.status).toBe('UNAUTHORIZED_NUMBER');

    // 4. Verify user phone with code
    const verifyPayload = {
      event: 'message.received',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'evt-verify-1', remoteJid: '5511988887777@s.whatsapp.net', fromMe: false },
        from: '5511988887777@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: code,
      },
    };
    const signedVerify = signWebhookBody(verifyPayload, secret);
    const verifyRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedVerify.signature)
      .send(signedVerify.raw);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.status).toBe('LINKED');

    // 5. Send natural-language expense (creates PENDING by default since autoConfirmLowRisk=false)
    const expensePayload = {
      event: 'message.received',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'evt-exp-1', remoteJid: '5511988887777@s.whatsapp.net', fromMe: false },
        from: '5511988887777@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: 'Gastei 200 reais no mercado hoje no cartão Nubank.',
      },
    };
    const signedExp = signWebhookBody(expensePayload, secret);
    const expRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedExp.signature)
      .send(signedExp.raw);
    expect(expRes.status).toBe(200);
    expect(expRes.body.status).toBe('PROCESSED');
    expect(expRes.body.transactionId).toBeTruthy();

    // 6. Duplicate webhook delivery must be deduplicated cleanly
    const dupRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedExp.signature)
      .send(signedExp.raw);
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.status).toBe('DUPLICATE');

    // 7. Confirm pending transaction by replying "sim"
    const confirmPayload = {
      event: 'message.received',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'evt-confirm-1', remoteJid: '5511988887777@s.whatsapp.net', fromMe: false },
        from: '5511988887777@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: 'sim',
      },
    };
    const signedConfirm = signWebhookBody(confirmPayload, secret);
    const confirmRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedConfirm.signature)
      .send(signedConfirm.raw);
    expect(confirmRes.status).toBe(200);

    // Verify transaction is now CONFIRMED in user's ledger with R$ 200,00
    const txs = await request(app).get('/api/transactions').set('Cookie', cookie);
    expect(txs.body.transactions).toHaveLength(1);
    expect(txs.body.transactions[0].amountCents).toBe(20000);
    expect(txs.body.transactions[0].status).toBe('CONFIRMED');
    expect(txs.body.transactions[0].accountName).toBe('Cartão Nubank');
  });

  it('permite validar e registrar gastos na conversa consigo mesmo (self-chat) sem loop e ignora mensagens para terceiros', async () => {
    const { app, cfg } = createTestHarness();
    const secret = cfg.WAAKG_WEBHOOK_SECRET;

    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Diego Self', email: 'diego@example.com', password: 'Password123!' });
    const cookie = reg.headers['set-cookie'];
    const csrf = reg.body.csrfToken as string;

    const linkRes = await request(app)
      .post('/api/whatsapp/link/start')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ phone: '(11) 97777-6666' });
    const code = linkRes.body.verificationCode as string;

    // 1. Self-chat message.sent with verification code must LINK the account
    const selfVerify = {
      event: 'message.sent',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'self-verify-1', remoteJid: '5511977776666@s.whatsapp.net', fromMe: true },
        from: '5511977776666@s.whatsapp.net',
        receiver: '5511977776666@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: code,
      },
    };
    const signedSelfVerify = signWebhookBody(selfVerify, secret);
    const verifyRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedSelfVerify.signature)
      .send(signedSelfVerify.raw);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.status).toBe('LINKED');

    // 2. Echo of the bot's own reply must be IGNORED (no infinite loop)
    const echoPayload = {
      event: 'message.sent',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'self-echo-1', remoteJid: '5511977776666@s.whatsapp.net', fromMe: true },
        from: '5511977776666@s.whatsapp.net',
        receiver: '5511977776666@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content:
          'Número vinculado com sucesso! Agora você pode enviar despesas e receitas por aqui, por exemplo: "Gastei 50 reais no mercado hoje no Pix".',
      },
    };
    const signedEcho = signWebhookBody(echoPayload, secret);
    const echoRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedEcho.signature)
      .send(signedEcho.raw);
    expect(echoRes.status).toBe(200);
    expect(echoRes.body.status).toBe('IGNORED');

    // 3. Outgoing message sent to ANOTHER person (from !== receiver) must stay IGNORED
    const toOther = {
      event: 'message.sent',
      sessionId: 'main',
      timestamp: new Date().toISOString(),
      data: {
        key: { id: 'other-1', remoteJid: '5511911112222@s.whatsapp.net', fromMe: true },
        from: '5511911112222@s.whatsapp.net',
        receiver: '5511977776666@s.whatsapp.net',
        isGroup: false,
        chatType: 'PERSONAL',
        type: 'text',
        content: 'Gastei 100 no mercado',
      },
    };
    const signedOther = signWebhookBody(toOther, secret);
    const otherRes = await request(app)
      .post('/api/webhooks/whatsapp/wa-akg')
      .set('Content-Type', 'application/json')
      .set('X-Webhook-Signature', signedOther.signature)
      .send(signedOther.raw);
    expect(otherRes.status).toBe(200);
    expect(otherRes.body.status).toBe('IGNORED');
  });
});
