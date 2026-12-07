import React, { useState } from 'react';
import { ShieldCheck, MessageSquare, Sparkles, ArrowRight, KeyRound } from 'lucide-react';
import { BRAND } from '@shared/brand';
import type { UserProfile } from '@shared/types';
import { apiFetch, setCsrfToken } from '../lib/api';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

type Mode = 'login' | 'register' | 'recovery';

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [recoveryStep, setRecoveryStep] = useState<'request' | 'reset'>('request');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ user: UserProfile; csrfToken: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setCsrfToken(res.csrfToken);
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const res = await apiFetch<{ user: UserProfile; csrfToken: string }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email,
            password,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || BRAND.defaultTimezone,
          }),
        });
        setCsrfToken(res.csrfToken);
        onAuthenticated(res.user);
      } else if (mode === 'recovery' && recoveryStep === 'request') {
        const res = await apiFetch<{ message: string; devResetToken?: string; devNotice?: string }>(
          '/api/auth/recovery/request',
          {
            method: 'POST',
            body: JSON.stringify({ email }),
          }
        );
        setInfo(
          res.devResetToken
            ? `${res.message} (${res.devNotice} Token local: ${res.devResetToken})`
            : res.message
        );
        if (res.devResetToken) setResetToken(res.devResetToken);
        setRecoveryStep('reset');
      } else if (mode === 'recovery' && recoveryStep === 'reset') {
        const res = await apiFetch<{ message: string }>('/api/auth/recovery/reset', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, newPassword }),
        });
        setInfo(res.message);
        setMode('login');
        setRecoveryStep('request');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a operação.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-teal-950 via-teal-900 to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl grid md:grid-cols-2 bg-white rounded-2xl shadow-2xl overflow-hidden">
        {/* Left brand panel */}
        <div className="bg-teal-900 text-teal-50 p-8 md:p-10 flex flex-col justify-between">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-800/80 text-teal-100 text-xs font-medium mb-6">
              <Sparkles className="w-3.5 h-3.5" />
              Finanças pessoais inteligentes
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-white">{BRAND.name}</h1>
            <p className="mt-3 text-teal-100/90 text-sm leading-relaxed">{BRAND.tagline}</p>

            <div className="mt-8 space-y-4">
              <div className="flex gap-3">
                <MessageSquare className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-white">Envie em português natural</p>
                  <p className="text-xs text-teal-200/85">
                    “Gastei 200 reais no mercado hoje no cartão Nubank” vira lançamento organizado.
                  </p>
                </div>
              </div>
              <div className="flex gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-white">Privacidade e controle</p>
                  <p className="text-xs text-teal-200/85">
                    Dados isolados por conta, confirmação antes de registrar dúvidas e exportação/exclusão LGPD.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <p className="mt-8 text-[11px] text-teal-300/80">
            Valores armazenados com precisão em centavos (BRL) e fuso horário configurável.
          </p>
        </div>

        {/* Right form panel */}
        <div className="p-8 md:p-10 flex flex-col justify-center">
          <div className="flex gap-2 mb-6 border-b border-slate-200 pb-3">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`px-3 py-1.5 text-sm font-medium rounded-lg transition ${
                mode === 'login' ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Entrar
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`px-3 py-1.5 text-sm font-medium rounded-lg transition ${
                mode === 'register' ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Criar conta
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('recovery');
                setRecoveryStep('request');
                setError(null);
              }}
              className={`px-3 py-1.5 text-sm font-medium rounded-lg transition ${
                mode === 'recovery' ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Recuperar senha
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
              {error}
            </div>
          )}
          {info && (
            <div role="status" className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm break-all">
              {info}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-sm font-medium text-slate-700 mb-1">
                  Nome completo
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex.: Ana Silva"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-teal-600"
                />
              </div>
            )}

            {(mode !== 'recovery' || recoveryStep === 'request') && (
              <div>
                <label htmlFor="auth-email" className="block text-sm font-medium text-slate-700 mb-1">
                  E-mail
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="voce@exemplo.com"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-teal-600"
                />
              </div>
            )}

            {mode !== 'recovery' && (
              <div>
                <label htmlFor="auth-password" className="block text-sm font-medium text-slate-700 mb-1">
                  Senha
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Mínimo de 8 caracteres' : 'Sua senha'}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:border-teal-600"
                />
              </div>
            )}

            {mode === 'recovery' && recoveryStep === 'reset' && (
              <>
                <div>
                  <label htmlFor="reset-token" className="block text-sm font-medium text-slate-700 mb-1">
                    Token de recuperação
                  </label>
                  <input
                    id="reset-token"
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="new-password" className="block text-sm font-medium text-slate-700 mb-1">
                    Nova senha
                  </label>
                  <input
                    id="new-password"
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Mínimo de 8 caracteres"
                    className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm transition disabled:opacity-60"
            >
              {mode === 'recovery' ? <KeyRound className="w-4 h-4" /> : <ArrowRight className="w-4 h-4" />}
              {loading
                ? 'Processando...'
                : mode === 'login'
                  ? 'Entrar na minha conta'
                  : mode === 'register'
                    ? 'Criar conta gratuita'
                    : recoveryStep === 'request'
                      ? 'Solicitar recuperação'
                      : 'Redefinir senha'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
