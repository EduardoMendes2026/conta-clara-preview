import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Link2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TestTube2,
  Unlink,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { UserProfile, WhatsAppConnectionStatus } from '@shared/types';
import { formatDateTimeBR } from '@shared/format';
import { apiFetch } from '../lib/api';

interface WhatsAppPageProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
}

export function WhatsAppPage({ user, onUserUpdated }: WhatsAppPageProps) {
  const [status, setStatus] = useState<WhatsAppConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [phoneInput, setPhoneInput] = useState('');
  const [verificationInfo, setVerificationInfo] = useState<{
    verificationCode: string;
    expiresAt: string;
    instructions: string;
  } | null>(null);
  const [actionMsg, setActionMsg] = useState<{ kind: 'success' | 'error'; text: string; guidance?: string | null } | null>(
    null
  );
  const [testing, setTesting] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  async function loadStatus() {
    setLoading(true);
    try {
      const res = await apiFetch<WhatsAppConnectionStatus>('/api/whatsapp/status');
      setStatus(res);
    } catch (err) {
      setActionMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Erro ao consultar status do gateway.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStatus();
  }, []);

  async function handleStartLink(e: React.FormEvent) {
    e.preventDefault();
    setActionMsg(null);
    try {
      const res = await apiFetch<{
        verificationCode: string;
        expiresAt: string;
        instructions: string;
      }>('/api/whatsapp/link/start', {
        method: 'POST',
        body: JSON.stringify({ phone: phoneInput }),
      });
      setVerificationInfo(res);
      await loadStatus();
    } catch (err) {
      setActionMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Erro ao iniciar vínculo.' });
    }
  }

  async function handleUnlink() {
    if (!confirm('Desvincular seu número de WhatsApp desta conta?')) return;
    try {
      await apiFetch('/api/whatsapp/link', { method: 'DELETE' });
      setVerificationInfo(null);
      setActionMsg({ kind: 'success', text: 'Número desvinculado com sucesso.' });
      await loadStatus();
    } catch (err) {
      setActionMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Erro ao desvincular.' });
    }
  }

  async function handleTestIntegration() {
    setTesting(true);
    setActionMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; detail: string; guidance?: string }>('/api/whatsapp/test', {
        method: 'POST',
      });
      setActionMsg({ kind: 'success', text: res.detail, guidance: res.guidance });
      await loadStatus();
    } catch (err) {
      setActionMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Teste de integração falhou.',
      });
      await loadStatus();
    } finally {
      setTesting(false);
    }
  }

  async function handleReconnect() {
    setReconnecting(true);
    setActionMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; guidance?: string }>('/api/whatsapp/reconnect', {
        method: 'POST',
      });
      setActionMsg({ kind: res.ok ? 'success' : 'error', text: res.message, guidance: res.guidance });
      await loadStatus();
    } catch (err) {
      setActionMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Erro ao solicitar reconexão.' });
    } finally {
      setReconnecting(false);
    }
  }

  async function handleToggleAutoConfirm(checked: boolean) {
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ autoConfirmLowRisk: checked }),
      });
      onUserUpdated(res.user);
    } catch (err) {
      setActionMsg({ kind: 'error', text: err instanceof Error ? err.message : 'Erro ao atualizar preferência.' });
    }
  }

  const badgeForSession = (s?: WhatsAppConnectionStatus['sessionStatus']) => {
    if (s === 'CONNECTED') return { label: 'Conectado', cls: 'bg-emerald-100 text-emerald-900', icon: Wifi };
    if (s === 'CONNECTING') return { label: 'Aguardando pareamento', cls: 'bg-amber-100 text-amber-900', icon: RefreshCw };
    if (s === 'UNCONFIGURED') return { label: 'Não configurado', cls: 'bg-slate-200 text-slate-800', icon: WifiOff };
    return { label: 'Desconectado / Erro', cls: 'bg-rose-100 text-rose-900', icon: WifiOff };
  };

  const badge = badgeForSession(status?.sessionStatus);
  const StatusIcon = badge.icon;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Conexão WhatsApp (WA-AKG)</h2>
          <p className="text-sm text-slate-600">
            Configure o gateway WA-AKG, valide seu número e controle a confirmação de lançamentos.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadStatus}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm text-slate-700"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Atualizar status
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={handleTestIntegration}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium disabled:opacity-60"
          >
            <TestTube2 className="w-4 h-4" /> {testing ? 'Testando...' : 'Testar integração'}
          </button>
        </div>
      </div>

      {actionMsg && (
        <div
          role="status"
          className={`p-4 rounded-xl border text-sm ${
            actionMsg.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <p className="font-medium">{actionMsg.text}</p>
          {actionMsg.guidance && <p className="mt-1 text-xs opacity-90">{actionMsg.guidance}</p>}
        </div>
      )}

      {/* Status overview cards */}
      {status && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Saúde do gateway ({status.provider})</p>
            <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold">
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full ${badge.cls}`}>
                <StatusIcon className="w-3.5 h-3.5" /> {badge.label}
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              Sessão: <span className="font-mono">{status.sessionIdMasked || 'não definida'}</span>
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Webhook HMAC-SHA256:{' '}
              <strong>{status.webhookSecretConfigured ? 'Ativo' : 'Pendente (configure WAAKG_WEBHOOK_SECRET)'}</strong>
            </p>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Seu número vinculado</p>
            <p className="mt-2 text-lg font-bold text-slate-900">
              {status.linkedPhoneMasked || 'Nenhum número vinculado'}
            </p>
            <p className="mt-1 text-xs">
              {status.linkedPhoneVerified ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Verificado e autorizado
                </span>
              ) : (
                <span className="text-amber-700">Aguardando validação por código</span>
              )}
            </p>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Última atividade recebida</p>
            <p className="mt-2 text-sm font-semibold text-slate-900">
              {status.lastMessageAt ? formatDateTimeBR(status.lastMessageAt, user.timezone) : 'Nenhuma mensagem recebida'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Endpoint do webhook: <code className="bg-slate-100 px-1 rounded">{status.webhookEndpointPath}</code>
            </p>
          </div>
        </div>
      )}

      {/* Last error & practical guidance */}
      {status?.lastError && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            <span>Diagnóstico atual da conexão</span>
          </div>
          <p>{status.lastError}</p>
          {status.lastErrorGuidance && (
            <p className="text-xs text-amber-900 bg-white/70 p-2.5 rounded-lg border border-amber-200">
              <strong>Como resolver:</strong> {status.lastErrorGuidance}
            </p>
          )}
          {status.configured && status.sessionStatus !== 'CONNECTED' && (
            <div className="pt-1">
              <button
                type="button"
                disabled={reconnecting}
                onClick={handleReconnect}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-800 hover:bg-amber-900 text-white text-xs font-medium"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${reconnecting ? 'animate-spin' : ''}`} />
                {reconnecting ? 'Enviando reconexão...' : 'Tentar reconectar sessão no WA-AKG'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Link phone number */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Vincular e validar seu número</h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Por segurança, apenas o número explicitamente vinculado e verificado por código pode criar, consultar ou
            alterar lançamentos da sua conta. Mensagens de terceiros ou de grupos são ignoradas automaticamente.
          </p>

          <form onSubmit={handleStartLink} className="flex gap-2">
            <input
              type="tel"
              required
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="(11) 99999-8888"
              className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
            >
              Gerar código
            </button>
          </form>

          {verificationInfo && (
            <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-sm space-y-1">
              <p className="text-xs text-teal-800 font-medium">Código de validação (expira em 15 min):</p>
              <p className="text-2xl font-mono font-bold text-teal-950 tracking-wider">
                {verificationInfo.verificationCode}
              </p>
              <p className="text-xs text-teal-900">{verificationInfo.instructions}</p>
            </div>
          )}

          {status?.linkedPhoneMasked && (
            <button
              type="button"
              onClick={handleUnlink}
              className="inline-flex items-center gap-1.5 text-xs text-rose-700 hover:underline font-medium"
            >
              <Unlink className="w-3.5 h-3.5" /> Desvincular número atual
            </button>
          )}
        </section>

        {/* Confirmation rules & examples */}
        <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-teal-700" />
            <h3 className="text-base font-semibold text-slate-900">Confirmação e exemplos de mensagens</h3>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-stone-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={user.autoConfirmLowRisk}
              onChange={(e) => handleToggleAutoConfirm(e.target.checked)}
              className="mt-1 rounded border-slate-400 text-teal-700"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              <strong className="text-slate-900 block">Registrar automaticamente lançamentos de baixo risco</strong>
              Quando ativado, mensagens sem ambiguidade, com alta confiança (&ge; 85%) e valor até{' '}
              <strong>R$ {(user.lowRiskLimitCents / 100).toFixed(2).replace('.', ',')}</strong> são confirmadas na hora.
              Qualquer dúvida sobre categoria, conta ou valor sempre pedirá confirmação antes.
            </span>
          </label>

          <div className="space-y-1.5 text-xs text-slate-700">
            <p className="font-semibold text-slate-900">Exemplos suportados em português:</p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600">
              <li>“Gastei 200 reais no mercado hoje no cartão Nubank.”</li>
              <li>“Recebi 3500 de salário”</li>
              <li>“Paguei 89,90 de internet no Pix”</li>
              <li>“Ontem gastei 42 no almoço”</li>
              <li>“Abasteci 180 no crédito”</li>
              <li>“Corrige a última despesa para 220”</li>
              <li>“Desfaz o último lançamento”</li>
            </ul>
          </div>
        </section>
      </div>

      {/* Technical & Legal Assessment of Baileys / WA-AKG */}
      <section className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-700" />
          <h3 className="text-base font-semibold text-slate-900">
            Arquitetura modular e avaliação técnica/jurídica (WA-AKG / Baileys)
          </h3>
        </div>
        <div className="grid md:grid-cols-2 gap-4 text-xs text-slate-600 leading-relaxed">
          <div className="p-3.5 rounded-lg bg-stone-50 border border-slate-200">
            <p className="font-semibold text-slate-900 mb-1">Riscos da dependência de Baileys (WA-AKG)</p>
            <p>
              O WA-AKG utiliza a biblioteca não oficial <code>@whiskeysockets/baileys</code> (emulação do protocolo
              WhatsApp Web). Essa abordagem não é homologada pela Meta, pode contrariar os Termos de Serviço do WhatsApp
              em uso comercial ou automatizado, está sujeita a bloqueio de número, desconexões inesperadas e quebras após
              atualizações do protocolo. Não há garantia de disponibilidade (SLA).
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-teal-50/60 border border-teal-200">
            <p className="font-semibold text-teal-950 mb-1 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-teal-700" /> Pronto para migrar para Meta Cloud API
            </p>
            <p className="text-teal-900/90">
              Toda a comunicação com o WA-AKG fica isolada no adaptador <code>WaAkgAdapter</code>, separado do núcleo
              financeiro e do parser. Para evoluir para produção comercial com conformidade contratual, basta implementar a
              mesma interface <code>WhatsAppGatewayAdapter</code> apontando para a API oficial da Meta.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
