import React, { useEffect, useState } from 'react';
import {
  Download,
  History,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Check,
  X,
} from 'lucide-react';
import type {
  Account,
  Category,
  PaymentMethod,
  Transaction,
  TransactionHistoryEntry,
  TransactionOrigin,
  TransactionStatus,
  TransactionType,
} from '@shared/types';
import { ORIGIN_LABELS, PAYMENT_METHOD_LABELS, STATUS_LABELS } from '@shared/types';
import { formatBRL, formatDateBR, formatDateTimeBR, getTodayInTimezone, parseCurrencyToCents } from '@shared/format';
import { apiFetch } from '../lib/api';

interface TransactionsPageProps {
  timezone: string;
  hideValues: boolean;
  onDataChanged: () => void;
}

export function TransactionsPage({ timezone, hideValues, onDataChanged }: TransactionsPageProps) {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterAccount, setFilterAccount] = useState('');
  const [filterOrigin, setFilterOrigin] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');

  // Modal form
  const [showForm, setShowForm] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [formType, setFormType] = useState<TransactionType>('EXPENSE');
  const [formAmount, setFormAmount] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formDate, setFormDate] = useState(() => getTodayInTimezone(timezone));
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formAccountId, setFormAccountId] = useState('');
  const [formPaymentMethod, setFormPaymentMethod] = useState<PaymentMethod>('PIX');
  const [formInstallments, setFormInstallments] = useState(1);

  // CSV Import modal
  const [showImport, setShowImport] = useState(false);
  const [csvText, setCsvText] = useState('');

  // History modal
  const [historyTx, setHistoryTx] = useState<Transaction | null>(null);
  const [historyEntries, setHistoryEntries] = useState<TransactionHistoryEntry[]>([]);

  async function loadMetadata() {
    const [catRes, accRes] = await Promise.all([
      apiFetch<{ categories: Category[] }>('/api/categories'),
      apiFetch<{ accounts: Account[] }>('/api/accounts'),
    ]);
    setCategories(catRes.categories);
    setAccounts(accRes.accounts);
  }

  async function loadTransactions() {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (filterType) params.set('type', filterType);
      if (filterCategory) params.set('categoryId', filterCategory);
      if (filterAccount) params.set('accountId', filterAccount);
      if (filterOrigin) params.set('origin', filterOrigin);
      if (filterStatus) params.set('status', filterStatus);
      if (filterFrom) params.set('from', filterFrom);
      if (filterTo) params.set('to', filterTo);

      const res = await apiFetch<{ transactions: Transaction[] }>(`/api/transactions?${params.toString()}`);
      setTransactions(res.transactions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar lançamentos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMetadata();
  }, []);

  useEffect(() => {
    loadTransactions();
  }, [search, filterType, filterCategory, filterAccount, filterOrigin, filterStatus, filterFrom, filterTo]);

  function openCreateModal() {
    setEditingTx(null);
    setFormType('EXPENSE');
    setFormAmount('');
    setFormDescription('');
    setFormDate(getTodayInTimezone(timezone));
    setFormCategoryId('');
    setFormAccountId('');
    setFormPaymentMethod('PIX');
    setFormInstallments(1);
    setShowForm(true);
  }

  function openEditModal(tx: Transaction) {
    setEditingTx(tx);
    setFormType(tx.type);
    setFormAmount((tx.amountCents / 100).toFixed(2).replace('.', ','));
    setFormDescription(tx.description);
    setFormDate(tx.occurredOn);
    setFormCategoryId(tx.categoryId || '');
    setFormAccountId(tx.accountId || '');
    setFormPaymentMethod(tx.paymentMethod);
    setFormInstallments(1);
    setShowForm(true);
  }

  async function handleSaveTransaction(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const amountCents = parseCurrencyToCents(formAmount);
    if (!amountCents || amountCents <= 0) {
      setError('Informe um valor válido maior que zero.');
      return;
    }

    try {
      if (editingTx) {
        await apiFetch(`/api/transactions/${editingTx.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            type: formType,
            amountCents,
            description: formDescription,
            occurredOn: formDate,
            categoryId: formCategoryId || null,
            accountId: formAccountId || null,
            paymentMethod: formPaymentMethod,
          }),
        });
        setNotice('Lançamento atualizado com registro no histórico.');
      } else {
        await apiFetch('/api/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: formType,
            amountCents,
            description: formDescription,
            occurredOn: formDate,
            categoryId: formCategoryId || null,
            accountId: formAccountId || null,
            paymentMethod: formPaymentMethod,
            installments: formInstallments,
          }),
        });
        setNotice(
          formInstallments > 1
            ? `Lançamento parcelado em ${formInstallments}x criado com sucesso.`
            : 'Lançamento criado com sucesso.'
        );
      }
      setShowForm(false);
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar lançamento.');
    }
  }

  async function handleQuickStatus(tx: Transaction, status: TransactionStatus) {
    try {
      await apiFetch(`/api/transactions/${tx.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status.');
    }
  }

  async function handleUndo(tx: Transaction) {
    try {
      await apiFetch(`/api/transactions/${tx.id}/undo`, { method: 'POST' });
      setNotice('Última alteração desfeita.');
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao desfazer lançamento.');
    }
  }

  async function handleDelete(tx: Transaction) {
    if (!confirm(`Excluir permanentemente "${tx.description}"?`)) return;
    try {
      await apiFetch(`/api/transactions/${tx.id}`, { method: 'DELETE' });
      setNotice('Lançamento excluído.');
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir.');
    }
  }

  async function openHistory(tx: Transaction) {
    setHistoryTx(tx);
    try {
      const res = await apiFetch<{ history: TransactionHistoryEntry[] }>(`/api/transactions/${tx.id}/history`);
      setHistoryEntries(res.history);
    } catch {
      setHistoryEntries([]);
    }
  }

  async function handleImportCsv(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiFetch<{ imported: number; errors: string[] }>('/api/transactions/import/csv', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText }),
      });
      setNotice(
        `${res.imported} lançamento(s) importado(s).${res.errors.length ? ` ${res.errors.length} linha(s) ignorada(s).` : ''}`
      );
      setShowImport(false);
      setCsvText('');
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na importação CSV.');
    }
  }

  const originBadge = (origin: TransactionOrigin) => {
    if (origin === 'WHATSAPP')
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    if (origin === 'IMPORT')
      return 'bg-sky-100 text-sky-800 border-sky-200';
    return 'bg-slate-100 text-slate-700 border-slate-200';
  };

  const statusBadge = (status: TransactionStatus) => {
    if (status === 'CONFIRMED') return 'bg-teal-50 text-teal-800';
    if (status === 'PENDING') return 'bg-amber-100 text-amber-900';
    if (status === 'REVERSED') return 'bg-purple-100 text-purple-900';
    return 'bg-rose-100 text-rose-900';
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Lançamentos</h2>
          <p className="text-sm text-slate-600">
            Organize receitas e despesas do aplicativo, WhatsApp e importações CSV.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/transactions/export/csv"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium"
          >
            <Download className="w-4 h-4" /> Exportar CSV
          </a>
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium"
          >
            <Upload className="w-4 h-4" /> Importar CSV
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium shadow-xs"
          >
            <Plus className="w-4 h-4" /> Novo lançamento
          </button>
        </div>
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

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar descrição ou mensagem original..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
        </div>
        <select
          aria-label="Filtrar por tipo"
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
        >
          <option value="">Todos os tipos</option>
          <option value="EXPENSE">Despesas</option>
          <option value="INCOME">Receitas</option>
        </select>
        <select
          aria-label="Filtrar por categoria"
          value={filterCategory}
          onChange={(e) => setFilterCategory(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
        >
          <option value="">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por conta"
          value={filterAccount}
          onChange={(e) => setFilterAccount(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
        >
          <option value="">Todas as contas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por origem"
          value={filterOrigin}
          onChange={(e) => setFilterOrigin(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
        >
          <option value="">Todas as origens</option>
          <option value="APP">Aplicativo</option>
          <option value="WHATSAPP">WhatsApp</option>
          <option value="IMPORT">Importação CSV</option>
        </select>
        <select
          aria-label="Filtrar por status"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
        >
          <option value="">Todos os status</option>
          <option value="CONFIRMED">Confirmado</option>
          <option value="PENDING">Pendente</option>
          <option value="REJECTED">Rejeitado</option>
          <option value="REVERSED">Estornado</option>
        </select>
        <div className="flex gap-2">
          <input
            type="date"
            aria-label="Data inicial"
            value={filterFrom}
            onChange={(e) => setFilterFrom(e.target.value)}
            className="w-1/2 px-2 py-2 rounded-lg border border-slate-300 text-xs"
          />
          <input
            type="date"
            aria-label="Data final"
            value={filterTo}
            onChange={(e) => setFilterTo(e.target.value)}
            className="w-1/2 px-2 py-2 rounded-lg border border-slate-300 text-xs"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-xs">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Carregando lançamentos...</div>
        ) : transactions.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhum lançamento encontrado com os filtros atuais.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-stone-50 text-xs font-semibold text-slate-600 uppercase">
                <th className="py-3 px-4">Data</th>
                <th className="py-3 px-4">Descrição</th>
                <th className="py-3 px-4">Categoria / Conta</th>
                <th className="py-3 px-4">Origem / Status</th>
                <th className="py-3 px-4 text-right">Valor</th>
                <th className="py-3 px-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.map((tx) => (
                <tr key={tx.id} className="hover:bg-stone-50/70">
                  <td className="py-3 px-4 whitespace-nowrap text-slate-700">{formatDateBR(tx.occurredOn)}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900 flex items-center gap-1.5">
                      <span>{tx.description}</span>
                    </div>
                    {tx.originalText && (
                      <p className="text-xs text-slate-500 italic mt-0.5">“{tx.originalText}”</p>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <div className="text-slate-800">{tx.categoryName || 'Sem categoria'}</div>
                    <div className="text-xs text-slate-500">
                      {tx.accountName || 'Sem conta'} · {PAYMENT_METHOD_LABELS[tx.paymentMethod]}
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${originBadge(
                          tx.origin
                        )}`}
                      >
                        {tx.origin === 'WHATSAPP' && <MessageSquare className="w-3 h-3" />}
                        {ORIGIN_LABELS[tx.origin]}
                      </span>
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${statusBadge(tx.status)}`}>
                        {STATUS_LABELS[tx.status]}
                      </span>
                    </div>
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-semibold whitespace-nowrap ${
                      tx.type === 'INCOME' ? 'text-emerald-700' : 'text-slate-900'
                    }`}
                  >
                    {tx.type === 'INCOME' ? '+' : '-'} {formatBRL(tx.amountCents, hideValues)}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {tx.status === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            title="Confirmar"
                            onClick={() => handleQuickStatus(tx, 'CONFIRMED')}
                            className="p-1.5 rounded hover:bg-teal-50 text-teal-700"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            title="Rejeitar"
                            onClick={() => handleQuickStatus(tx, 'REJECTED')}
                            className="p-1.5 rounded hover:bg-rose-50 text-rose-700"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        title="Editar"
                        onClick={() => openEditModal(tx)}
                        className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        title="Desfazer / Estornar"
                        onClick={() => handleUndo(tx)}
                        className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        title="Histórico de alterações"
                        onClick={() => openHistory(tx)}
                        className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
                      >
                        <History className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        title="Excluir"
                        onClick={() => handleDelete(tx)}
                        className="p-1.5 rounded hover:bg-rose-50 text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Create / Edit Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full p-6">
            <h3 className="text-lg font-bold text-slate-900 mb-4">
              {editingTx ? 'Editar lançamento' : 'Novo lançamento'}
            </h3>
            <form onSubmit={handleSaveTransaction} className="space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setFormType('EXPENSE')}
                  className={`py-2 rounded-lg text-sm font-medium border ${
                    formType === 'EXPENSE'
                      ? 'bg-rose-50 border-rose-300 text-rose-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  Despesa
                </button>
                <button
                  type="button"
                  onClick={() => setFormType('INCOME')}
                  className={`py-2 rounded-lg text-sm font-medium border ${
                    formType === 'INCOME'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  Receita
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Valor (R$)</label>
                  <input
                    type="text"
                    required
                    value={formAmount}
                    onChange={(e) => setFormAmount(e.target.value)}
                    placeholder="200,00"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Data</label>
                  <input
                    type="date"
                    required
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                <input
                  type="text"
                  required
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Ex.: Mercado da semana"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Categoria</label>
                  <select
                    value={formCategoryId}
                    onChange={(e) => setFormCategoryId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Sem categoria</option>
                    {categories
                      .filter((c) => c.type === formType)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Conta / Cartão</label>
                  <select
                    value={formAccountId}
                    onChange={(e) => setFormAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Sem conta</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Forma de pagamento</label>
                  <select
                    value={formPaymentMethod}
                    onChange={(e) => setFormPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
                  >
                    {Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {!editingTx && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Parcelas</label>
                    <input
                      type="number"
                      min={1}
                      max={48}
                      value={formInstallments}
                      onChange={(e) => setFormInstallments(Number(e.target.value) || 1)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
                >
                  Salvar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showImport && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full p-6">
            <h3 className="text-lg font-bold text-slate-900 mb-2">Importar CSV</h3>
            <p className="text-xs text-slate-600 mb-3">
              Cole o conteúdo CSV com cabeçalhos <code className="bg-slate-100 px-1 rounded">data,tipo,descricao,valor_brl,categoria</code>.
            </p>
            <form onSubmit={handleImportCsv} className="space-y-3">
              <textarea
                rows={7}
                required
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'data,tipo,descricao,valor_brl,categoria\n2026-12-01,DESPESA,Supermercado,145.90,Mercado'}
                className="w-full p-3 rounded-lg border border-slate-300 text-xs font-mono"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
                >
                  Importar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* History Modal */}
      {historyTx && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-slate-900">Histórico de alterações</h3>
              <button type="button" onClick={() => setHistoryTx(null)} className="text-slate-500 hover:text-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 mb-4">{historyTx.description}</p>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {historyEntries.map((entry) => (
                <div key={entry.id} className="p-3 rounded-lg bg-stone-50 border border-slate-200 text-xs">
                  <div className="flex justify-between font-semibold text-slate-800">
                    <span>{entry.action}</span>
                    <span>{ORIGIN_LABELS[entry.source]}</span>
                  </div>
                  <p className="text-slate-500 mt-0.5">{formatDateTimeBR(entry.createdAt, timezone)}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
