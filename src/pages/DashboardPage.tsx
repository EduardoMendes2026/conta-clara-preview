import React, { useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Check,
  Clock,
  CreditCard,
  TrendingUp,
  Wallet,
  X,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import type { DashboardSummary } from '@shared/types';
import { ORIGIN_LABELS, STATUS_LABELS } from '@shared/types';
import { formatBRL, formatDateBR, formatMonthLabel, getCurrentMonthInTimezone, shiftMonth } from '@shared/format';
import { apiFetch } from '../lib/api';

interface DashboardPageProps {
  timezone: string;
  hideValues: boolean;
  onNavigate: (tab: 'dashboard' | 'transactions' | 'planning' | 'whatsapp' | 'settings') => void;
  refreshSignal: number;
}

function deltaLabel(current: number, previous: number): string {
  if (previous === 0) return current === 0 ? '0% vs mês anterior' : 'Novo no período';
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}% vs mês anterior`;
}

export function DashboardPage({ timezone, hideValues, onNavigate, refreshSignal }: DashboardPageProps) {
  const [month, setMonth] = useState(() => getCurrentMonthInTimezone(timezone));
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<DashboardSummary>(`/api/dashboard?month=${month}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o painel.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [month, refreshSignal]);

  async function handleResolvePending(id: string, status: 'CONFIRMED' | 'REJECTED') {
    setBusyId(id);
    try {
      await apiFetch(`/api/transactions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar o lançamento.');
    } finally {
      setBusyId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-10 w-56 bg-slate-200 rounded-lg" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white rounded-xl border border-slate-200" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm">
        {error}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Header & Month selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Painel financeiro</h2>
          <p className="text-sm text-slate-600">Visão consolidada do período e lançamentos pendentes.</p>
        </div>

        <div className="inline-flex items-center gap-2 bg-white border border-slate-200 rounded-xl p-1 shadow-xs">
          <button
            type="button"
            aria-label="Mês anterior"
            onClick={() => setMonth((m) => shiftMonth(m, -1))}
            className="p-2 rounded-lg hover:bg-slate-100 text-slate-700"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="px-3 text-sm font-semibold text-slate-800 min-w-24 text-center">
            {formatMonthLabel(month)}
          </span>
          <button
            type="button"
            aria-label="Próximo mês"
            onClick={() => setMonth((m) => shiftMonth(m, 1))}
            className="p-2 rounded-lg hover:bg-slate-100 text-slate-700"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Budget alerts */}
      {data.budgetAlerts.length > 0 && (
        <div className="space-y-2">
          {data.budgetAlerts.map((alert) => (
            <div
              key={alert.budgetId}
              className={`flex items-center justify-between gap-3 p-3.5 rounded-xl border text-sm ${
                alert.level === 'EXCEEDED'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  <strong>{alert.categoryName}:</strong> {alert.percent}% do orçamento mensal utilizado (
                  {formatBRL(alert.spentCents, hideValues)} de {formatBRL(alert.limitCents, hideValues)}).
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('planning')}
                className="text-xs font-semibold underline shrink-0"
              >
                Ver planejamento
              </button>
            </div>
          ))}
        </div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>Saldo em contas</span>
            <Wallet className="w-4 h-4 text-teal-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {formatBRL(data.totalAccountBalanceCents, hideValues)}
          </p>
          <p className="mt-1 text-xs text-slate-500">{data.accounts.length} conta(s) cadastrada(s)</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>Receitas no mês</span>
            <ArrowUpCircle className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700">{formatBRL(data.incomeCents, hideValues)}</p>
          <p className="mt-1 text-xs text-slate-500">{deltaLabel(data.incomeCents, data.previousIncomeCents)}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>Despesas no mês</span>
            <ArrowDownCircle className="w-4 h-4 text-rose-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-rose-700">{formatBRL(data.expenseCents, hideValues)}</p>
          <p className="mt-1 text-xs text-slate-500">{deltaLabel(data.expenseCents, data.previousExpenseCents)}</p>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
            <span>Resultado líquido</span>
            <TrendingUp className="w-4 h-4 text-teal-700" />
          </div>
          <p className={`mt-2 text-2xl font-bold ${data.netCents >= 0 ? 'text-teal-800' : 'text-rose-700'}`}>
            {formatBRL(data.netCents, hideValues)}
          </p>
          <p className="mt-1 text-xs text-slate-500">{deltaLabel(data.netCents, data.previousNetCents)}</p>
        </div>
      </div>

      {/* Pending confirmations */}
      {data.pendingTransactions.length > 0 && (
        <section className="bg-amber-50/70 border border-amber-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-700" />
              <h3 className="text-sm font-semibold text-amber-950">
                Lançamentos pendentes de confirmação ({data.pendingTransactions.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="text-xs font-medium text-amber-900 underline"
            >
              Revisar todos
            </button>
          </div>
          <div className="space-y-2">
            {data.pendingTransactions.map((tx) => (
              <div
                key={tx.id}
                className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-lg border border-amber-200/80 p-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-slate-900">{tx.description}</span>
                    {tx.origin === 'WHATSAPP' && (
                      <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-medium">
                        <MessageSquare className="w-3 h-3" /> WhatsApp
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatDateBR(tx.occurredOn)} · {tx.categoryName || 'Sem categoria'} ·{' '}
                    {tx.accountName || 'Sem conta vinculada'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 mr-2">
                    {formatBRL(tx.amountCents, hideValues)}
                  </span>
                  <button
                    type="button"
                    disabled={busyId === tx.id}
                    onClick={() => handleResolvePending(tx.id, 'CONFIRMED')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
                  >
                    <Check className="w-3.5 h-3.5" /> Confirmar
                  </button>
                  <button
                    type="button"
                    disabled={busyId === tx.id}
                    onClick={() => handleResolvePending(tx.id, 'REJECTED')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium"
                  >
                    <X className="w-3.5 h-3.5" /> Rejeitar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Charts row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Receitas vs. Despesas (últimos 6 meses)</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.monthlySeries}>
                <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                <YAxis
                  tick={{ fontSize: 11 }}
                  tickFormatter={(v) => (hideValues ? '•••' : `R$${Math.round(Number(v) / 100)}`)}
                />
                <Tooltip
                  formatter={(value: number) => formatBRL(value, hideValues)}
                  contentStyle={{ borderRadius: 10, borderColor: '#e2e8f0', fontSize: 12 }}
                />
                <Bar dataKey="incomeCents" name="Receitas" fill="#059669" radius={[6, 6, 0, 0]} />
                <Bar dataKey="expenseCents" name="Despesas" fill="#e11d48" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Despesas por categoria</h3>
          {data.byCategory.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center text-slate-500 text-sm">
              <p>Nenhuma despesa confirmada neste mês.</p>
            </div>
          ) : (
            <>
              <div className="h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={data.byCategory}
                      dataKey="totalCents"
                      nameKey="categoryName"
                      innerRadius={42}
                      outerRadius={70}
                      paddingAngle={2}
                    >
                      {data.byCategory.map((entry, idx) => (
                        <Cell key={idx} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v: number) => formatBRL(v, hideValues)} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-3 space-y-1.5 max-h-32 overflow-y-auto">
                {data.byCategory.slice(0, 6).map((c) => (
                  <li key={c.categoryName} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 truncate text-slate-700">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                      <span className="truncate">{c.categoryName}</span>
                    </span>
                    <span className="font-medium text-slate-900 shrink-0 ml-2">
                      {formatBRL(c.totalCents, hideValues)} ({c.percentage}%)
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      {/* Accounts & Recent Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Saldo por conta</h3>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs font-medium text-teal-700 hover:underline"
            >
              Gerenciar
            </button>
          </div>
          {data.accounts.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              Nenhuma conta cadastrada ainda. Cadastre suas contas e cartões em Configurações.
            </p>
          ) : (
            <ul className="space-y-3">
              {data.accounts.map((acc) => (
                <li key={acc.id} className="flex items-center justify-between p-3 rounded-lg bg-stone-50 border border-slate-100">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: acc.color }}
                    >
                      <CreditCard className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">{acc.name}</p>
                      <p className="text-xs text-slate-500">{acc.institution || 'Conta pessoal'}</p>
                    </div>
                  </div>
                  <span className="text-sm font-semibold text-slate-900 shrink-0 ml-2">
                    {formatBRL(acc.currentBalanceCents, hideValues)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Lançamentos recentes</h3>
            <button
              type="button"
              onClick={() => onNavigate('transactions')}
              className="text-xs font-medium text-teal-700 hover:underline"
            >
              Ver todos
            </button>
          </div>
          {data.recentTransactions.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              Ainda não há lançamentos. Crie o primeiro manualmente ou envie uma mensagem pelo WhatsApp.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recentTransactions.map((tx) => (
                <div key={tx.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-slate-900 truncate">{tx.description}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                        {ORIGIN_LABELS[tx.origin]}
                      </span>
                      {tx.status !== 'CONFIRMED' && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                          {STATUS_LABELS[tx.status]}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {formatDateBR(tx.occurredOn)} · {tx.categoryName || 'Sem categoria'}
                      {tx.accountName ? ` · ${tx.accountName}` : ''}
                    </p>
                  </div>
                  <span
                    className={`text-sm font-semibold shrink-0 ${
                      tx.type === 'INCOME' ? 'text-emerald-700' : 'text-slate-900'
                    }`}
                  >
                    {tx.type === 'INCOME' ? '+' : '-'} {formatBRL(tx.amountCents, hideValues)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
