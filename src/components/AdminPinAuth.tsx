'use client';

import React, { useState, useRef, useEffect } from 'react';
import Image from 'next/image';
import {
  Lock,
  ShieldCheck,
  AlertCircle,
  Delete,
  KeyRound,
  ArrowLeft,
  CheckCircle2,
  Sparkles,
  Store,
  Layers,
  HelpCircle
} from 'lucide-react';

interface AdminPinAuthProps {
  onSuccess: () => void;
}

export default function AdminPinAuth({ onSuccess }: AdminPinAuthProps) {
  const [master2, setMaster2] = useState(false);
  const [masterPin, setMasterPin] = useState('');
  const [pin, setPin] = useState<string[]>(['', '', '', '', '', '']);
  const [error, setError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newPin, setNewPin] = useState('');
  const [recoverySuccess, setRecoverySuccess] = useState<{ message: string; code?: string } | null>(null);

  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (!recoveryMode && !master2) {
      inputRefs.current[0]?.focus();
    }
  }, [recoveryMode, master2]);

  const handleDigitChange = (index: number, value: string) => {
    if (value && !/^\d+$/.test(value)) return;

    const newPinArr = [...pin];
    newPinArr[index] = value ? value.slice(-1) : '';
    setPin(newPinArr);
    setError(false);
    setErrorMessage('');

    if (value && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }

    if (newPinArr.every(d => d !== '')) {
      validatePin(newPinArr.join(''));
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pin[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').trim();
    if (/^\d{6}$/.test(pasted)) {
      const digits = pasted.split('');
      setPin(digits);
      validatePin(pasted);
    }
  };

  const validatePin = async (candidate: string) => {
    if (isValidating) return;
    setIsValidating(true);
    try {
      const res = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: candidate }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        sessionStorage.setItem('novaesweb_admin_auth', 'authenticated');
        if (data.token) {
          sessionStorage.setItem('novaesweb_admin_token', data.token);
        }
        onSuccess();
        return;
      }
      setError(true);
      setErrorMessage(data.error || 'Código de acesso incorreto. Tente novamente.');
    } catch {
      setError(true);
      setErrorMessage('Falha ao validar acesso com o servidor. Tente novamente.');
    } finally {
      setIsValidating(false);
    }

    setTimeout(() => {
      setPin(['', '', '', '', '', '']);
      inputRefs.current[0]?.focus();
    }, 500);
  };

  async function enterMaster2(event: React.FormEvent) {
    event.preventDefault();
    if (isValidating) return;
    setIsValidating(true);
    setErrorMessage('');
    try {
      const response = await fetch('/api/master2/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: masterPin }),
      });
      if (response.ok) {
        window.location.assign('/master2');
        return;
      }
      const result = await response.json().catch(() => ({}));
      setErrorMessage(result.error || 'Falha ao entrar no Master 2.');
    } catch {
      setErrorMessage('Falha ao conectar. Tente novamente.');
    } finally {
      setIsValidating(false);
    }
  }

  async function handleRecoverPassword(e: React.FormEvent) {
    e.preventDefault();
    if (isValidating) return;
    setIsValidating(true);
    setErrorMessage('');
    setRecoverySuccess(null);

    const isTargetMaster2 = master2;
    const url = isTargetMaster2 ? '/api/master2/session' : '/api/admin/auth';

    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recoveryCode: recoveryCode.trim(),
          newPin: newPin.trim(),
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.success || data.authenticated)) {
        setRecoverySuccess({
          message: data.message || 'Senha redefinida com sucesso!',
          code: data.newRecoveryCode || data.recoveryCode,
        });
        if (isTargetMaster2) {
          setTimeout(() => {
            window.location.assign('/master2');
          }, 1500);
        } else {
          sessionStorage.setItem('novaesweb_admin_auth', 'authenticated');
          if (data.token) {
            sessionStorage.setItem('novaesweb_admin_token', data.token);
          }
          setTimeout(() => {
            onSuccess();
          }, 1200);
        }
        return;
      }

      setErrorMessage(data.error || 'Código de recuperação ou chave inválida.');
    } catch {
      setErrorMessage('Erro de conexão ao recuperar senha.');
    } finally {
      setIsValidating(false);
    }
  }

  const handleKeypadPress = (num: string) => {
    const firstEmpty = pin.findIndex(d => d === '');
    if (firstEmpty !== -1) {
      handleDigitChange(firstEmpty, num);
    }
  };

  const handleKeypadBackspace = () => {
    const lastFilled = [...pin].reverse().findIndex(d => d !== '');
    if (lastFilled !== -1) {
      const actualIndex = 5 - lastFilled;
      const newPinArr = [...pin];
      newPinArr[actualIndex] = '';
      setPin(newPinArr);
      inputRefs.current[actualIndex]?.focus();
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 flex flex-col justify-between relative overflow-hidden text-zinc-100 font-sans selection:bg-amber-500/30">
      {/* Background Image with Depth & Dark Vignette */}
      <div className="absolute inset-0 z-0">
        <Image
          src="https://images.unsplash.com/photo-1513104890138-7c749659a591?w=1920&auto=format&fit=crop&q=80"
          alt="Artisan Pizza Background"
          fill
          priority
          className="object-cover object-center scale-105 blur-[2px] opacity-25"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/80 to-zinc-950/90" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_0%,rgba(9,9,11,0.85)_100%)]" />
      </div>

      {/* Decorative Glows */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] bg-amber-500/10 rounded-full blur-[140px] pointer-events-none z-0" />
      {master2 && (
        <div className="absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[450px] h-[450px] bg-fuchsia-600/15 rounded-full blur-[130px] pointer-events-none z-0 transition-all duration-700" />
      )}

      {/* Top Navbar / Brand Bar */}
      <header className="relative z-10 w-full max-w-7xl mx-auto px-6 py-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-400 via-amber-500 to-amber-700 flex items-center justify-center shadow-lg shadow-amber-500/20 text-zinc-950 font-black">
            🍕
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-base tracking-tight text-white">Bella Pizza</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-300 font-bold tracking-wide uppercase">
                Painel Modelo
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">Terminal Operacional de Pedidos & Logística</p>
          </div>
        </div>

        <div className="hidden sm:flex items-center gap-4 text-xs font-medium text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Servidor Local Ativo
          </span>
          <span className="text-zinc-600">|</span>
          <span className="text-zinc-400">Ambiente Seguro NovaesWeb</span>
        </div>
      </header>

      {/* Main Login Card Center */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-[420px] w-full bg-zinc-900/85 backdrop-blur-xl border border-zinc-800/90 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/80 space-y-6">
          
          {/* Environment Switcher Tabs */}
          <div className="grid grid-cols-2 p-1 bg-zinc-950/80 border border-zinc-800/80 rounded-2xl">
            <button
              type="button"
              disabled={isValidating}
              aria-pressed={!master2}
              onClick={() => {
                setMaster2(false);
                setErrorMessage('');
                setRecoveryMode(false);
                setRecoverySuccess(null);
              }}
              className={`flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold transition-all ${
                !master2
                  ? 'bg-amber-500 text-zinc-950 shadow-md shadow-amber-500/20'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Store className="w-3.5 h-3.5" />
              <span>Painel do Lojista</span>
            </button>
            <button
              type="button"
              disabled={isValidating}
              aria-pressed={master2}
              onClick={() => {
                setMaster2(true);
                setErrorMessage('');
                setRecoveryMode(false);
                setRecoverySuccess(null);
              }}
              className={`flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold transition-all ${
                master2
                  ? 'bg-gradient-to-r from-fuchsia-600 to-pink-600 text-white shadow-md shadow-fuchsia-600/30'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Master 2</span>
            </button>
          </div>

          {/* MODO RECUPERAÇÃO DE SENHA */}
          {recoveryMode ? (
            <form onSubmit={handleRecoverPassword} className="space-y-4 text-left animate-fade-in">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryMode(false);
                    setErrorMessage('');
                    setRecoverySuccess(null);
                  }}
                  className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-white transition"
                  title="Voltar ao login"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div>
                  <h2 className="text-base font-extrabold text-white">
                    Recuperar {master2 ? 'PIN do Master 2' : 'PIN do Lojista'}
                  </h2>
                  <p className="text-[11px] text-zinc-400">
                    Insira o código de emergência ou chave do servidor.
                  </p>
                </div>
              </div>

              {recoverySuccess && (
                <div className="p-4 rounded-2xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 text-xs space-y-2">
                  <div className="flex items-center gap-2 font-bold text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                    <span>{recoverySuccess.message}</span>
                  </div>
                  {recoverySuccess.code && (
                    <div className="mt-1 pt-2 border-t border-emerald-800/40 text-[11px] text-emerald-200">
                      <span>Novo código de recuperação:</span>
                      <div className="font-mono bg-zinc-950/70 border border-emerald-700/50 p-2 rounded-lg text-white font-bold mt-1 tracking-wider text-center select-all">
                        {recoverySuccess.code}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="text-xs font-semibold text-zinc-300 block mb-1.5">
                  Código de Recuperação ou Chave Mestre
                </label>
                <input
                  type="text"
                  required
                  value={recoveryCode}
                  onChange={e => setRecoveryCode(e.target.value)}
                  placeholder="NW-XXXX-XXXX-XXXX-XXXX ou chave"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400 font-mono tracking-wide"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-zinc-300 block mb-1.5">
                  Novo PIN {master2 ? '(1 a 6 números)' : '(6 números)'}
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  value={newPin}
                  onChange={e => setNewPin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="Ex.: 123456"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400 font-mono tracking-widest text-center text-sm"
                />
              </div>

              {errorMessage && (
                <p className="text-xs text-amber-300 flex items-center gap-1.5 p-2 rounded-xl bg-amber-950/30 border border-amber-800/40" role="alert">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{errorMessage}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={isValidating}
                className={`w-full py-3 rounded-xl font-bold text-xs transition shadow-lg ${
                  master2
                    ? 'bg-fuchsia-600 hover:bg-fuchsia-500 text-white shadow-fuchsia-600/20'
                    : 'bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-amber-500/20'
                } disabled:opacity-50`}
              >
                {isValidating ? 'Redefinindo...' : 'Cadastrar Novo PIN e Entrar'}
              </button>
            </form>
          ) : master2 ? (
            /* MODO MASTER 2 LOGIN */
            <form onSubmit={enterMaster2} className="space-y-5 text-left animate-fade-in">
              <div className="text-center space-y-1.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-fuchsia-600 to-pink-600 flex items-center justify-center text-white mx-auto shadow-lg shadow-fuchsia-600/30">
                  <Layers className="w-6 h-6" />
                </div>
                <h1 className="text-xl font-black text-white tracking-tight">Master 2 — Central</h1>
                <p className="text-xs text-zinc-400">
                  Central de integração técnica e homologação do Kit Entregador.
                </p>
              </div>

              <div>
                <label className="text-xs font-semibold text-zinc-300 block mb-1.5">
                  PIN de Acesso Técnico
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="current-password"
                  pattern="[0-9]{1,6}"
                  maxLength={6}
                  required
                  value={masterPin}
                  onChange={event => setMasterPin(event.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="••••••"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-center text-lg font-mono tracking-widest text-white focus:outline-none focus:border-fuchsia-500 transition"
                />
              </div>

              {errorMessage && (
                <p className="text-xs text-amber-300 flex items-center justify-center gap-1.5 p-2 rounded-xl bg-amber-950/30 border border-amber-800/40" role="alert">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{errorMessage}</span>
                </p>
              )}

              <button
                disabled={isValidating}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-fuchsia-600 to-pink-600 hover:from-fuchsia-500 hover:to-pink-500 disabled:opacity-50 font-bold text-xs text-white transition shadow-lg shadow-fuchsia-600/30 active:scale-[0.99]"
              >
                {isValidating ? 'Validando acesso...' : 'Entrar na Central Master 2'}
              </button>

              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryMode(true);
                    setErrorMessage('');
                  }}
                  className="text-xs text-zinc-400 hover:text-fuchsia-300 transition underline underline-offset-4"
                >
                  Esqueci o PIN do Master 2
                </button>
              </div>
            </form>
          ) : (
            /* MODO LOJISTA PADRÃO */
            <div className="space-y-5 animate-fade-in">
              <div className="text-center space-y-1.5">
                <div className="w-13 h-13 rounded-2xl bg-gradient-to-br from-amber-400 via-amber-500 to-amber-700 flex items-center justify-center text-zinc-950 mx-auto shadow-xl shadow-amber-500/20">
                  <Lock className="w-6 h-6 text-zinc-950" />
                </div>
                <h1 className="text-xl font-black text-white tracking-tight">
                  Acesso Restrito ao Painel
                </h1>
                <p className="text-xs text-zinc-400">
                  Digite o PIN de 6 dígitos para desbloquear o terminal da pizzaria.
                </p>
              </div>

              {/* 6 Caixas de Dígitos */}
              <div className="space-y-3">
                <div className="flex justify-center gap-2" onPaste={handlePaste}>
                  {pin.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={el => { inputRefs.current[idx] = el; }}
                      type="password"
                      inputMode="numeric"
                      maxLength={1}
                      disabled={isValidating}
                      value={digit}
                      onChange={e => handleDigitChange(idx, e.target.value)}
                      onKeyDown={e => handleKeyDown(idx, e)}
                      className={`w-11 h-13 text-center text-2xl font-black rounded-xl border bg-zinc-950 text-white focus:outline-none transition-all duration-150 ${
                        error
                          ? 'border-red-500 ring-2 ring-red-500/30 bg-red-950/20'
                          : digit
                          ? 'border-amber-400 ring-2 ring-amber-400/20 text-amber-300'
                          : 'border-zinc-800 focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20'
                      }`}
                    />
                  ))}
                </div>

                {error && (
                  <p className="text-xs text-amber-300 flex items-center justify-center gap-1.5 p-2 rounded-xl bg-amber-950/30 border border-amber-800/40">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{errorMessage}</span>
                  </p>
                )}
              </div>

              {/* Teclado Numérico Elegante */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(num => (
                  <button
                    key={num}
                    type="button"
                    disabled={isValidating}
                    onClick={() => handleKeypadPress(num)}
                    className="h-11 rounded-xl bg-zinc-950/70 hover:bg-zinc-800 border border-zinc-800/80 text-white font-extrabold text-base transition flex items-center justify-center shadow-sm active:scale-95"
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={isValidating}
                  onClick={() => setPin(['', '', '', '', '', ''])}
                  className="h-11 rounded-xl bg-zinc-950/40 hover:bg-zinc-800 text-zinc-500 hover:text-zinc-300 text-xs font-bold transition flex items-center justify-center border border-zinc-800/60"
                >
                  Limpar
                </button>
                <button
                  type="button"
                  disabled={isValidating}
                  onClick={() => handleKeypadPress('0')}
                  className="h-11 rounded-xl bg-zinc-950/70 hover:bg-zinc-800 border border-zinc-800/80 text-white font-extrabold text-base transition flex items-center justify-center shadow-sm active:scale-95"
                >
                  0
                </button>
                <button
                  type="button"
                  disabled={isValidating}
                  onClick={handleKeypadBackspace}
                  className="h-11 rounded-xl bg-zinc-950/40 hover:bg-zinc-800 text-zinc-400 hover:text-white text-xs font-bold transition flex items-center justify-center border border-zinc-800/60"
                  title="Apagar"
                >
                  <Delete className="w-5 h-5" />
                </button>
              </div>

              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryMode(true);
                    setErrorMessage('');
                  }}
                  className="text-xs text-zinc-400 hover:text-amber-300 flex items-center gap-1.5 transition underline underline-offset-4"
                >
                  <KeyRound className="w-3.5 h-3.5 text-zinc-500" />
                  <span>Esqueci o PIN / Recuperar senha</span>
                </button>
              </div>
            </div>
          )}

          {/* Card Footer Security Indicator */}
          <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-500">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
              <span>Criptografia HMAC-SHA256</span>
            </div>
            <span>NovaesWeb Core v3.8</span>
          </div>

        </div>
      </main>

      {/* Modern Comprehensive Footer */}
      <footer className="relative z-10 w-full border-t border-zinc-900 bg-zinc-950/80 backdrop-blur-md px-6 py-4 text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-4">
            <span className="text-zinc-400 font-semibold">© 2026 Bella Pizza & NovaesWeb</span>
            <span className="hidden sm:inline text-zinc-700">•</span>
            <span>Todos os direitos reservados</span>
            <span className="hidden sm:inline text-zinc-700">•</span>
            <span className="text-zinc-400">Terminal Homologado</span>
          </div>

          <div className="flex items-center justify-center gap-4 text-[11px]">
            <a href="/privacidade" className="hover:text-zinc-300 transition">Privacidade</a>
            <span className="text-zinc-700">•</span>
            <a href="/" className="hover:text-amber-300 transition">Ir para Cardápio Público</a>
            <span className="text-zinc-700">•</span>
            <span className="text-emerald-500 font-semibold flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              Segurança Ativa
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
