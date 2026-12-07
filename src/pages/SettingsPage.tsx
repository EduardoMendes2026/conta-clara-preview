import React, { useEffect, useState } from 'react';
import { CreditCard, Download, Globe, Plus, Shield, Tag, Trash2 } from 'lucide-react';
import type { Account, AccountType, Category, TransactionType, UserProfile } from '@shared/types';
import { ACCOUNT_TYPE_LABELS } from '@shared/types';
import { formatBRL, parseCurrencyToCents } from '@shared/format';
import { apiFetch } from '../lib/api';

interface SettingsPageProps {
  user: UserProfile;
  hideValues: boolean;
  onUserUpdated: (user: UserProfile) => void;
  onLoggedOut: () => void;
  onDataChanged: () => void;
}

const TIMEZONES = [
  'America/Sao_Paulo',
  'America/Manaus',
  'America/Bahia',
  'America/Fortaleza',
  'America/Recife',
  'America/Belem',
  'America/Cuiaba',
  'America/Rio_Branco',
  'Europe/Lisbon',
  'UTC',
];

export function SettingsPage({ user, hideValues, onUserUpdated, onLoggedOut, onDataChanged }: SettingsPageProps) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Account form
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<AccountType>('CHECKING');
  const [accInst, setAccInst] = useState('');
  const [accInitial, setAccInitial] = useState('0');
  const [accColor, setAccColor] = useState('#0F766E');

  // Category form
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<TransactionType>('EXPENSE');
  const [catColor, setCatColor] = useState('#0F766E');

  // Profile / Privacy form
  const [timezone, setTimezone] = useState(user.timezone);
  const [retentionDays, setRetentionDays] = useState(user.messageRetentionDays);
  const [lowRiskLimit, setLowRiskLimit] = useState((user.lowRiskLimitCents / 100).toFixed(2).replace('.', ','));
  const [deletePassword, setDeletePassword] = useState('');

  async function loadAll() {
    const [aRes, cRes] = await Promise.all([
      apiFetch<{ accounts: Account[] }>('/api/accounts'),
      apiFetch<{ categories: Category[] }>('/api/categories'),
    ]);
    setAccounts(aRes.accounts);
    setCategories(cRes.categories);
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleAddAccount(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const initialBalanceCents = parseCurrencyToCents(accInitial) ?? 0;
    try {
      await apiFetch('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: accName,
          type: accType,
          institution: accInst || null,
          initialBalanceCents,
          color: accColor,
        }),
      });
      setAccName('');
      setAccInst('');
      setAccInitial('0');
      setNotice('Conta cadastrada com sucesso.');
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar conta.');
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/categories', {
        method: 'POST',
        body: JSON.stringify({ name: catName, type: catType, color: catColor }),
      });
      setCatName('');
      setNotice('Categoria criada com sucesso.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar categoria.');
    }
  }

  async function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const lowRiskLimitCents = parseCurrencyToCents(lowRiskLimit) ?? user.lowRiskLimitCents;
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          timezone,
          messageRetentionDays: retentionDays,
          lowRiskLimitCents,
        }),
      });
      onUserUpdated(res.user);
      setNotice('Preferências salvas com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar preferências.');
    }
  }

  async function handleDeleteMessages() {
    if (!confirm('Apagar todo o histórico de mensagens recebidas do WhatsApp e textos originais?')) return;
    try {
      const res = await apiFetch<{ deletedMessages: number }>('/api/auth/privacy/messages', { method: 'DELETE' });
      setNotice(`Histórico limpo (${res.deletedMessages} registro(s) removido(s)).`);
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao apagar mensagens.');
    }
  }

  async function handleDeleteAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!confirm('Esta ação é irreversível e excluirá sua conta e todos os dados financeiros. Continuar?')) return;
    try {
      await apiFetch('/api/auth/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      onLoggedOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir conta.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Configurações, Contas e Privacidade</h2>
        <p className="text-sm text-slate-600">
          Gerencie contas, cartões, categorias, fuso horário e seus direitos de privacidade (LGPD).
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
          {notice}
        </div>
      )}

      {/* Accounts & Categories */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Contas e cartões</h3>
          </div>
          <p className="text-xs text-slate-600">
            Cadastre seus cartões e bancos (ex.: Nubank, Itaú, Carteira) para que o WhatsApp vincule os lançamentos
            automaticamente.
          </p>

          <form onSubmit={handleAddAccount} className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
              placeholder="Nome (ex.: Cartão Nubank)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <select
              value={accType}
              onChange={(e) => setAccType(e.target.value as AccountType)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
            >
              {Object.entries(ACCOUNT_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={accInst}
              onChange={(e) => setAccInst(e.target.value)}
              placeholder="Instituição (ex.: Nubank)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="text"
              value={accInitial}
              onChange={(e) => setAccInitial(e.target.value)}
              placeholder="Saldo inicial (R$)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <div className="col-span-2 flex items-center gap-2">
              <input
                type="color"
                aria-label="Cor da conta"
                value={accColor}
                onChange={(e) => setAccColor(e.target.value)}
                className="h-9 w-12 rounded border border-slate-300"
              />
              <button
                type="submit"
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                <Plus className="w-4 h-4" /> Adicionar conta
              </button>
            </div>
          </form>

          <ul className="space-y-2">
            {accounts.map((a) => (
              <li
                key={a.id}
                className="flex items-center justify-between p-3 rounded-lg bg-stone-50 border border-slate-200 text-sm"
              >
                <div>
                  <span className="font-medium text-slate-900">{a.name}</span>
                  <span className="text-xs text-slate-500 ml-2">{ACCOUNT_TYPE_LABELS[a.type]}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-semibold">{formatBRL(a.currentBalanceCents ?? a.initialBalanceCents, hideValues)}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/accounts/${a.id}`, { method: 'DELETE' });
                      await loadAll();
                      onDataChanged();
                    }}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Categorias</h3>
          </div>

          <form onSubmit={handleAddCategory} className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="Nova categoria"
              className="col-span-2 px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <select
              value={catType}
              onChange={(e) => setCatType(e.target.value as TransactionType)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
            >
              <option value="EXPENSE">Despesa</option>
              <option value="INCOME">Receita</option>
            </select>
            <div className="col-span-3 flex items-center gap-2">
              <input
                type="color"
                aria-label="Cor da categoria"
                value={catColor}
                onChange={(e) => setCatColor(e.target.value)}
                className="h-9 w-12 rounded border border-slate-300"
              />
              <button
                type="submit"
                className="flex-1 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                Criar categoria
              </button>
            </div>
          </form>

          <div className="flex flex-wrap gap-2 max-h-64 overflow-y-auto pt-1">
            {categories.map((c) => (
              <span
                key={c.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-stone-100 border border-slate-200 text-xs text-slate-800"
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: c.color }} />
                {c.name}
                <span className="text-[10px] text-slate-500">({c.type === 'INCOME' ? 'R' : 'D'})</span>
                {!c.isSystem && (
                  <button
                    type="button"
                    aria-label={`Remover ${c.name}`}
                    onClick={async () => {
                      await apiFetch(`/api/categories/${c.id}`, { method: 'DELETE' });
                      await loadAll();
                    }}
                    className="text-slate-400 hover:text-rose-600 ml-0.5"
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
        </section>
      </div>

      {/* Timezone & LGPD Privacy */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Fuso horário e preferências</h3>
          </div>

          <form onSubmit={handleSavePreferences} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Fuso horário (usado em “hoje” e “ontem”)</label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
              >
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Retenção de mensagens (dias)</label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Limite baixo risco (R$)</label>
                <input
                  type="text"
                  value={lowRiskLimit}
                  onChange={(e) => setLowRiskLimit(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
            >
              Salvar preferências
            </button>
          </form>

        </section>

        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Privacidade e direitos do titular (LGPD)</h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Seus dados financeiros e mensagens são tratados exclusivamente para organização pessoal. Os logs do servidor
            não armazenam o texto integral das mensagens por padrão. Você pode exportar seus dados ou excluir seu
            histórico a qualquer momento.
          </p>

          <div className="flex flex-wrap gap-2">
            <a
              href="/api/auth/privacy/export"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium"
            >
              <Download className="w-4 h-4" /> Exportar todos os meus dados (JSON)
            </a>
            <button
              type="button"
              onClick={handleDeleteMessages}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-medium"
            >
              Apagar histórico de mensagens WhatsApp
            </button>
          </div>

          <form onSubmit={handleDeleteAccount} className="pt-4 border-t border-slate-200 space-y-2">
            <p className="text-xs font-semibold text-rose-800">Zona de perigo — Excluir conta permanentemente</p>
            <div className="flex gap-2">
              <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Confirme sua senha atual"
                className="flex-1 px-3 py-2 rounded-lg border border-rose-300 text-sm"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-medium"
              >
                Excluir conta
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
