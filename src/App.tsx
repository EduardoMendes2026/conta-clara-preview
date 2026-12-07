import React, { useEffect, useState } from 'react';
import {
  Eye,
  EyeOff,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  MessageSquare,
  Settings,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import { BRAND } from '@shared/brand';
import type { UserProfile } from '@shared/types';
import { apiFetch, setCsrfToken } from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { DashboardPage } from './pages/DashboardPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { PlanningPage } from './pages/PlanningPage';
import { WhatsAppPage } from './pages/WhatsAppPage';
import { SettingsPage } from './pages/SettingsPage';

type Tab = 'dashboard' | 'transactions' | 'planning' | 'whatsapp' | 'settings';

const NAV_ITEMS: Array<{ id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Painel', icon: LayoutDashboard },
  { id: 'transactions', label: 'Lançamentos', icon: ListOrdered },
  { id: 'planning', label: 'Planejamento', icon: Target },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageSquare },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [hideValues, setHideValues] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  useEffect(() => {
    apiFetch<{ user: UserProfile; csrfToken: string }>('/api/auth/me')
      .then((res) => {
        setCsrfToken(res.csrfToken);
        setUser(res.user);
        setHideValues(res.user.hideBalancesByDefault);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setCheckingAuth(false));
  }, []);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setCsrfToken('');
    setUser(null);
  }

  async function completeOnboarding() {
    if (!user) return;
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ onboardingCompleted: true }),
      });
      setUser(res.user);
    } catch {
      // ignore
    }
  }

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50 text-slate-600 text-sm">
        Carregando {BRAND.name}...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={(u) => {
          setUser(u);
          setHideValues(u.hideBalancesByDefault);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-stone-50 flex flex-col md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 bg-teal-800 text-white px-3 py-2 rounded-lg text-sm"
      >
        Pular para o conteúdo principal
      </a>

      {/* Sidebar (desktop) */}
      <aside className="md:w-64 bg-teal-950 text-teal-50 flex flex-col shrink-0">
        <div className="p-5 flex items-center justify-between border-b border-teal-900">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white">{BRAND.name}</h1>
            <p className="text-[11px] text-teal-300 truncate max-w-44">{user.email}</p>
          </div>
          <button
            type="button"
            aria-label={hideValues ? 'Mostrar valores' : 'Ocultar valores sensíveis'}
            title={hideValues ? 'Mostrar valores' : 'Ocultar valores sensíveis'}
            onClick={() => setHideValues((h) => !h)}
            className="p-2 rounded-lg bg-teal-900/70 hover:bg-teal-800 text-teal-100"
          >
            {hideValues ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>

        <nav aria-label="Navegação principal" className="p-3 flex md:flex-col gap-1 overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-sm font-medium whitespace-nowrap transition ${
                  active
                    ? 'bg-teal-700 text-white shadow-xs'
                    : 'text-teal-100/80 hover:bg-teal-900/70 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="mt-auto p-3 border-t border-teal-900 hidden md:block">
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2.5 px-3.5 py-2 rounded-xl text-sm text-teal-200 hover:bg-teal-900/80 hover:text-white transition"
          >
            <LogOut className="w-4 h-4" /> Encerrar sessão
          </button>
        </div>
      </aside>

      {/* Main content */}
      <main id="main-content" className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto space-y-5">
        {/* Guided onboarding card */}
        {!user.onboardingCompleted && (
          <section className="bg-gradient-to-r from-teal-800 to-emerald-800 text-white rounded-2xl p-5 shadow-sm relative">
            <button
              type="button"
              aria-label="Dispensar boas-vindas"
              onClick={completeOnboarding}
              className="absolute top-3 right-3 p-1.5 rounded-lg hover:bg-white/10 text-teal-100"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-emerald-200 text-xs font-semibold uppercase tracking-wide">
              <Sparkles className="w-4 h-4" /> Primeiros passos no {BRAND.name}
            </div>
            <h2 className="mt-1 text-lg font-bold">Olá, {user.name.split(' ')[0]}! Veja como começar em 3 passos:</h2>
            <div className="mt-3 grid sm:grid-cols-3 gap-3 text-xs text-teal-50">
              <div className="bg-white/10 rounded-xl p-3">
                <p className="font-semibold text-white">1. Cadastre suas contas</p>
                <p className="mt-1 opacity-90">Adicione seu banco ou cartão (ex.: Nubank) em Configurações.</p>
              </div>
              <div className="bg-white/10 rounded-xl p-3">
                <p className="font-semibold text-white">2. Vincule seu WhatsApp</p>
                <p className="mt-1 opacity-90">
                  Valide seu número com código único na aba WhatsApp. Só você acessa sua conta.
                </p>
              </div>
              <div className="bg-white/10 rounded-xl p-3">
                <p className="font-semibold text-white">3. Envie em português natural</p>
                <p className="mt-1 opacity-90">
                  Envie “Gastei 50 no mercado hoje no Pix” e confirme quando houver qualquer dúvida.
                </p>
              </div>
            </div>
          </section>
        )}

        {tab === 'dashboard' && (
          <DashboardPage
            timezone={user.timezone}
            hideValues={hideValues}
            onNavigate={setTab}
            refreshSignal={refreshSignal}
          />
        )}
        {tab === 'transactions' && (
          <TransactionsPage
            timezone={user.timezone}
            hideValues={hideValues}
            onDataChanged={() => setRefreshSignal((s) => s + 1)}
          />
        )}
        {tab === 'planning' && (
          <PlanningPage
            timezone={user.timezone}
            hideValues={hideValues}
            onDataChanged={() => setRefreshSignal((s) => s + 1)}
          />
        )}
        {tab === 'whatsapp' && <WhatsAppPage user={user} onUserUpdated={setUser} />}
        {tab === 'settings' && (
          <SettingsPage
            user={user}
            hideValues={hideValues}
            onUserUpdated={setUser}
            onLoggedOut={handleLogout}
            onDataChanged={() => setRefreshSignal((s) => s + 1)}
          />
        )}
      </main>
    </div>
  );
}
