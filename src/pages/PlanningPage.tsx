import React, { useEffect, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Info, PiggyBank, Plus, Target, Trash2 } from 'lucide-react';
import type { Account, Budget, Category, RecurringRule, SavingsGoal, Transaction } from '@shared/types';
import { formatBRL, formatDateBR, formatMonthLabel, getCurrentMonthInTimezone, getTodayInTimezone, parseCurrencyToCents, shiftDateDays, shiftMonth } from '@shared/format';
import { apiFetch } from '../lib/api';

interface PlanningPageProps {
  timezone: string;
  hideValues: boolean;
  onDataChanged: () => void;
}

type CalendarItem = { id: string; title: string; detail: string; cents?: number; prefix?: string };

function getCalendarItems(month: string, rules: RecurringRule[], goals: SavingsGoal[], transactions: Transaction[]) {
  const [year, monthNumber] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;
  const items: Record<string, CalendarItem[]> = {};
  const add = (date: string, item: CalendarItem) => {
    items[date] = [...(items[date] || []), item];
  };

  for (const transaction of transactions) {
    add(transaction.occurredOn, {
      id: `transaction-${transaction.id}`,
      title: transaction.description,
      detail: `${transaction.type === 'INCOME' ? 'Receita' : 'Despesa'}${transaction.categoryName ? ` · ${transaction.categoryName}` : ''}${transaction.status === 'PENDING' ? ' · Pendente' : ''}`,
      cents: transaction.amountCents,
      prefix: transaction.type === 'INCOME' ? '+ ' : '− ',
    });
  }

  for (const rule of rules) {
    if (!rule.active || monthEnd < rule.nextDueDate || monthEnd < rule.startDate) continue;
    const addIfInRange = (date: string) => {
      if (date >= monthStart && date <= monthEnd && date >= rule.nextDueDate && date >= rule.startDate && (!rule.endDate || date <= rule.endDate)) {
        add(date, { id: `rule-${rule.id}-${date}`, title: rule.description, detail: 'Compromisso recorrente', cents: rule.amountCents });
      }
    };

    if (rule.frequency === 'MONTHLY') {
      const day = Math.min(Math.max(rule.dayOfMonth, 1), daysInMonth);
      addIfInRange(`${month}-${String(day).padStart(2, '0')}`);
    } else if (rule.frequency === 'WEEKLY') {
      let date = rule.nextDueDate;
      while (date < monthStart) date = shiftDateDays(date, 7);
      while (date <= monthEnd) {
        addIfInRange(date);
        date = shiftDateDays(date, 7);
      }
    } else {
      const [, startMonth, startDay] = rule.startDate.split('-');
      if (Number(startMonth) === monthNumber) {
        const day = Math.min(Number(startDay), daysInMonth);
        addIfInRange(`${month}-${String(day).padStart(2, '0')}`);
      }
    }
  }

  for (const goal of goals) {
    if (goal.targetDate?.startsWith(`${month}-`)) {
      add(goal.targetDate, { id: `goal-${goal.id}`, title: goal.name, detail: 'Data da meta', cents: goal.targetCents });
    }
  }

  return { items, daysInMonth };
}

export function PlanningPage({ timezone, hideValues, onDataChanged }: PlanningPageProps) {
  const [month, setMonth] = useState(() => getCurrentMonthInTimezone(timezone));
  const [calendarMonth, setCalendarMonth] = useState(() => getCurrentMonthInTimezone(timezone));
  const [selectedDate, setSelectedDate] = useState(() => getTodayInTimezone(timezone));
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [rules, setRules] = useState<RecurringRule[]>([]);
  const [calendarTransactions, setCalendarTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Budget form
  const [bCatId, setBCatId] = useState('');
  const [bLimit, setBLimit] = useState('');
  const [bAlertPct, setBAlertPct] = useState(80);

  // Goal form
  const [gName, setGName] = useState('');
  const [gTarget, setGTarget] = useState('');
  const [gCurrent, setGCurrent] = useState('0');
  const [gDate, setGDate] = useState('');

  // Recurring form
  const [rDesc, setRDesc] = useState('');
  const [rAmount, setRAmount] = useState('');
  const [rCatId, setRCatId] = useState('');
  const [rAccId, setRAccId] = useState('');
  const [rStart, setRStart] = useState(() => getTodayInTimezone(timezone));

  const { items: calendarItems, daysInMonth } = getCalendarItems(calendarMonth, rules, goals, calendarTransactions);
  const [calendarYear, calendarMonthNumber] = calendarMonth.split('-').map(Number);
  const calendarLeadingDays = (new Date(Date.UTC(calendarYear, calendarMonthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const calendarCells: Array<string | null> = [
    ...Array.from({ length: calendarLeadingDays }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${calendarMonth}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (calendarCells.length % 7 !== 0) calendarCells.push(null);

  async function loadAll() {
    try {
      const [bRes, gRes, rRes, cRes, aRes] = await Promise.all([
        apiFetch<{ budgets: Budget[] }>(`/api/budgets?month=${month}`),
        apiFetch<{ goals: SavingsGoal[] }>('/api/goals'),
        apiFetch<{ rules: RecurringRule[] }>('/api/recurring'),
        apiFetch<{ categories: Category[] }>('/api/categories'),
        apiFetch<{ accounts: Account[] }>('/api/accounts'),
      ]);
      setBudgets(bRes.budgets);
      setGoals(gRes.goals);
      setRules(rRes.rules);
      setCategories(cRes.categories);
      setAccounts(aRes.accounts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar planejamento.');
    }
  }

  useEffect(() => {
    loadAll();
  }, [month]);

  useEffect(() => {
    const [year, monthNumber] = calendarMonth.split('-').map(Number);
    const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const end = `${calendarMonth}-${String(days).padStart(2, '0')}`;
    apiFetch<{ transactions: Transaction[] }>(`/api/transactions?from=${calendarMonth}-01&to=${end}`)
      .then((res) => setCalendarTransactions(res.transactions))
      .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao carregar lançamentos do calendário.'));
  }, [calendarMonth]);

  async function handleAddBudget(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const limitCents = parseCurrencyToCents(bLimit);
    if (!bCatId || !limitCents) {
      setError('Selecione uma categoria e informe um limite válido.');
      return;
    }
    try {
      await apiFetch('/api/budgets', {
        method: 'POST',
        body: JSON.stringify({ categoryId: bCatId, month, limitCents, alertThresholdPct: bAlertPct }),
      });
      setBLimit('');
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar orçamento.');
    }
  }

  async function handleAddGoal(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const targetCents = parseCurrencyToCents(gTarget);
    const currentCents = parseCurrencyToCents(gCurrent) ?? 0;
    if (!gName || !targetCents) {
      setError('Informe nome e valor-alvo da meta.');
      return;
    }
    try {
      await apiFetch('/api/goals', {
        method: 'POST',
        body: JSON.stringify({ name: gName, targetCents, currentCents, targetDate: gDate || null }),
      });
      setGName('');
      setGTarget('');
      setGCurrent('0');
      setGDate('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar meta.');
    }
  }

  async function handleAddRecurring(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const amountCents = parseCurrencyToCents(rAmount);
    if (!rDesc || !amountCents) {
      setError('Informe descrição e valor da recorrência.');
      return;
    }
    try {
      await apiFetch('/api/recurring', {
        method: 'POST',
        body: JSON.stringify({
          type: 'EXPENSE',
          description: rDesc,
          amountCents,
          categoryId: rCatId || null,
          accountId: rAccId || null,
          paymentMethod: 'OTHER',
          frequency: 'MONTHLY',
          dayOfMonth: Number(rStart.slice(8, 10)) || 5,
          startDate: rStart,
        }),
      });
      setRDesc('');
      setRAmount('');
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar recorrência.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Planejamento financeiro</h2>
          <p className="text-sm text-slate-600">Orçamentos mensais, metas de economia e compromissos recorrentes.</p>
        </div>
        <input
          type="month"
          aria-label="Mês do orçamento"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
        />
      </div>

      {/* Explicit non-advice disclaimer */}
      <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700">
        <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <span>
          Os orçamentos, alertas e metas são ferramentas de organização baseadas nos seus próprios registros. O sistema
          não oferece aconselhamento financeiro ou recomendações automatizadas de investimento.
        </span>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
          {error}
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Calendário financeiro</h3>
            <p className="text-xs text-slate-500">Lançamentos, recorrências e metas aparecem no dia exato.</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Mês anterior" onClick={() => {
              const next = shiftMonth(calendarMonth, -1);
              setCalendarMonth(next);
              setSelectedDate(`${next}-01`);
            }} className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50"><ChevronLeft className="w-4 h-4" /></button>
            <strong className="min-w-32 text-center text-sm text-slate-800">{formatMonthLabel(calendarMonth)}</strong>
            <button type="button" aria-label="Próximo mês" onClick={() => {
              const next = shiftMonth(calendarMonth, 1);
              setCalendarMonth(next);
              setSelectedDate(`${next}-01`);
            }} className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50"><ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center">
          {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((day) => (
            <div key={day} className="py-2 text-xs font-semibold text-slate-500">{day}</div>
          ))}
          {calendarCells.map((date, index) => {
            if (!date) return <div key={`empty-${index}`} className="min-h-12 rounded-lg" />;
            const day = Number(date.slice(-2));
            const hasItems = Boolean(calendarItems[date]?.length);
            const isSelected = selectedDate === date;
            const isToday = getTodayInTimezone(timezone) === date;
            return (
              <button key={date} type="button" aria-label={`${day} de ${formatMonthLabel(calendarMonth)}${hasItems ? ', com compromisso' : ''}`} aria-pressed={isSelected}
                onClick={() => setSelectedDate(date)}
                className={`min-h-12 rounded-lg border flex flex-col items-center justify-center gap-1 text-sm transition ${isSelected ? 'border-teal-700 bg-teal-700 text-white' : isToday ? 'border-teal-300 bg-teal-50 text-teal-900' : 'border-transparent hover:bg-slate-50 text-slate-800'}`}>
                <span>{day}</span>
                {hasItems && <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-white' : 'bg-amber-500'}`} />}
              </button>
            );
          })}
        </div>

        <div className="border-t border-slate-100 pt-3">
          <p className="text-sm font-semibold text-slate-800">{formatDateBR(selectedDate)}</p>
          {calendarItems[selectedDate]?.length ? (
            <ul className="mt-2 space-y-2">
              {calendarItems[selectedDate].map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-stone-50 px-3 py-2 text-sm">
                  <span><strong className="text-slate-800">{item.title}</strong><span className="ml-2 text-xs text-slate-500">{item.detail}</span></span>
                  {item.cents !== undefined && <span className="text-xs font-semibold text-slate-700">{formatBRL(item.cents, hideValues)}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="mt-1 text-xs text-slate-500">Nenhum compromisso ou meta nesta data.</p>}
        </div>
      </section>

      {/* Budgets */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <Target className="w-4 h-4 text-teal-700" />
          <h3 className="text-base font-semibold text-slate-900">Orçamentos por categoria ({month})</h3>
        </div>

        <form onSubmit={handleAddBudget} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <select
            value={bCatId}
            onChange={(e) => setBCatId(e.target.value)}
            required
            className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
          >
            <option value="">Categoria de despesa...</option>
            {categories
              .filter((c) => c.type === 'EXPENSE')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <input
            type="text"
            required
            value={bLimit}
            onChange={(e) => setBLimit(e.target.value)}
            placeholder="Limite (ex: 800,00)"
            className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
          <input
            type="number"
            min={10}
            max={100}
            value={bAlertPct}
            onChange={(e) => setBAlertPct(Number(e.target.value))}
            title="Alertar ao atingir (%)"
            className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
          >
            <Plus className="w-4 h-4" /> Definir limite
          </button>
        </form>

        {budgets.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">Nenhum orçamento definido para este mês.</p>
        ) : (
          <div className="space-y-3">
            {budgets.map((b) => {
              const spent = b.spentCents ?? 0;
              const pct = Math.min(100, Math.round((spent / b.limitCents) * 100));
              const exceeded = spent > b.limitCents;
              const warning = pct >= b.alertThresholdPct;
              return (
                <div key={b.id} className="p-3.5 rounded-lg bg-stone-50 border border-slate-200">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium text-slate-900">
                      {b.categoryName}
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-slate-600">
                        {formatBRL(spent, hideValues)} / <strong>{formatBRL(b.limitCents, hideValues)}</strong> (alerta em{' '}
                        {b.alertThresholdPct}%)
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/budgets/${b.id}`, { method: 'DELETE' });
                          loadAll();
                          onDataChanged();
                        }}
                        className="text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        exceeded ? 'bg-rose-600' : warning ? 'bg-amber-500' : 'bg-teal-600'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Goals + Recurring grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <PiggyBank className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Metas de economia</h3>
          </div>

          <form onSubmit={handleAddGoal} className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={gName}
              onChange={(e) => setGName(e.target.value)}
              placeholder="Ex.: Reserva de emergência"
              className="col-span-2 px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="text"
              required
              value={gTarget}
              onChange={(e) => setGTarget(e.target.value)}
              placeholder="Meta (R$)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="text"
              value={gCurrent}
              onChange={(e) => setGCurrent(e.target.value)}
              placeholder="Já guardado (R$)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="date"
              value={gDate}
              onChange={(e) => setGDate(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
            >
              Criar meta
            </button>
          </form>

          <div className="space-y-3">
            {goals.map((g) => {
              const pct = Math.min(100, Math.round((g.currentCents / g.targetCents) * 100));
              return (
                <div key={g.id} className="p-3 rounded-lg bg-stone-50 border border-slate-200">
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-medium text-slate-900">{g.name}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/goals/${g.id}`, { method: 'DELETE' });
                        loadAll();
                      }}
                      className="text-slate-400 hover:text-rose-600"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {formatBRL(g.currentCents, hideValues)} de {formatBRL(g.targetCents, hideValues)} ({pct}%)
                    {g.targetDate ? ` · Alvo: ${formatDateBR(g.targetDate)}` : ''}
                  </p>
                  <div className="mt-2 h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div className="h-full bg-emerald-600 rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Despesas recorrentes e compromissos</h3>
          </div>

          <form onSubmit={handleAddRecurring} className="grid grid-cols-2 gap-2">
            <input
              type="text"
              required
              value={rDesc}
              onChange={(e) => setRDesc(e.target.value)}
              placeholder="Ex.: Internet fibra"
              className="col-span-2 px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="text"
              required
              value={rAmount}
              onChange={(e) => setRAmount(e.target.value)}
              placeholder="Valor mensal (R$)"
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              type="date"
              required
              value={rStart}
              onChange={(e) => setRStart(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <select
              value={rCatId}
              onChange={(e) => setRCatId(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
            >
              <option value="">Categoria...</option>
              {categories
                .filter((c) => c.type === 'EXPENSE')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
            <select
              value={rAccId}
              onChange={(e) => setRAccId(e.target.value)}
              className="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white"
            >
              <option value="">Conta...</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="col-span-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
            >
              Cadastrar recorrência mensal (idempotente)
            </button>
          </form>

          <div className="space-y-2">
            {rules.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between p-3 rounded-lg bg-stone-50 border border-slate-200 text-sm"
              >
                <div>
                  <p className="font-medium text-slate-900">{r.description}</p>
                  <p className="text-xs text-slate-500">
                    Próximo vencimento: {formatDateBR(r.nextDueDate)} · {r.categoryName || 'Sem categoria'}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-slate-900">{formatBRL(r.amountCents, hideValues)}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/recurring/${r.id}`, { method: 'DELETE' });
                      loadAll();
                    }}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
