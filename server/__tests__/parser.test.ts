import { describe, expect, it } from 'vitest';
import { parseFinancialMessage, type ParserContext } from '../services/nlp/parser.js';

const baseCtx: ParserContext = {
  timezone: 'America/Sao_Paulo',
  now: new Date('2026-12-03T15:00:00Z'), // 2026-12-03 in Sao Paulo
  categories: [
    { id: 'cat-mercado', name: 'Mercado / Alimentação', type: 'EXPENSE' },
    { id: 'cat-restaurante', name: 'Restaurante', type: 'EXPENSE' },
    { id: 'cat-transporte', name: 'Transporte', type: 'EXPENSE' },
    { id: 'cat-contas', name: 'Contas e Internet', type: 'EXPENSE' },
    { id: 'cat-salario', name: 'Salário', type: 'INCOME' },
  ],
  accounts: [
    { id: 'acc-nubank', name: 'Cartão Nubank', institution: 'Nubank', type: 'CREDIT_CARD' },
    { id: 'acc-itau', name: 'Conta Itaú', institution: 'Itaú', type: 'CHECKING' },
  ],
};

describe('Parser financeiro em português do Brasil', () => {
  it('interpreta despesa completa com conta cadastrada e data relativa', () => {
    const res = parseFinancialMessage('Gastei 200 reais no mercado hoje no cartão Nubank.', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.type).toBe('EXPENSE');
    expect(res.amountCents).toBe(20000);
    expect(res.categoryId).toBe('cat-mercado');
    expect(res.accountId).toBe('acc-nubank');
    expect(res.paymentMethod).toBe('CARD');
    expect(res.occurredOn).toBe('2026-12-03');
    expect(res.ambiguities).toEqual([]);
  });

  it('interpreta receita de salário', () => {
    const res = parseFinancialMessage('Recebi 3500 de salário', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.type).toBe('INCOME');
    expect(res.amountCents).toBe(350000);
    expect(res.categoryId).toBe('cat-salario');
  });

  it('interpreta centavos com vírgula e Pix', () => {
    const res = parseFinancialMessage('Paguei 89,90 de internet no Pix', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.amountCents).toBe(8990);
    expect(res.paymentMethod).toBe('PIX');
    expect(res.categoryId).toBe('cat-contas');
  });

  it('interpreta data ontem e almoço como Restaurante', () => {
    const res = parseFinancialMessage('Ontem gastei 42 no almoço', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.amountCents).toBe(4200);
    expect(res.occurredOn).toBe('2026-12-02');
    expect(res.categoryId).toBe('cat-restaurante');
  });

  it('interpreta abastecimento no crédito como Transporte', () => {
    const res = parseFinancialMessage('Abasteci 180 no crédito', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.amountCents).toBe(18000);
    expect(res.paymentMethod).toBe('CREDIT_CARD');
    expect(res.categoryId).toBe('cat-transporte');
  });

  it('detecta comando de corrigir última despesa', () => {
    const res = parseFinancialMessage('Corrige a última despesa para 220', baseCtx);
    expect(res.kind).toBe('EDIT_LAST_AMOUNT');
    if (res.kind !== 'EDIT_LAST_AMOUNT') return;
    expect(res.amountCents).toBe(22000);
    expect(res.targetType).toBe('EXPENSE');
  });

  it('detecta comando de desfazer último lançamento', () => {
    const res = parseFinancialMessage('Desfaz o último lançamento', baseCtx);
    expect(res.kind).toBe('UNDO_LAST');
  });

  it('sinaliza ambiguidade quando conta mencionada não está cadastrada', () => {
    const ctxSemNubank: ParserContext = { ...baseCtx, accounts: [] };
    const res = parseFinancialMessage('Gastei 200 no mercado no cartão Nubank', ctxSemNubank);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.unmatchedAccountMention).toBe('Nubank');
    expect(res.ambiguities).toContain('ACCOUNT');
  });

  it('sinaliza ambiguidade de categoria em mensagem genérica', () => {
    const res = parseFinancialMessage('Gastei 200 reais hoje', baseCtx);
    expect(res.kind).toBe('CREATE_TRANSACTION');
    if (res.kind !== 'CREATE_TRANSACTION') return;
    expect(res.ambiguities).toContain('CATEGORY');
    expect(res.suggestedCategories.length).toBeGreaterThan(0);
  });
});
