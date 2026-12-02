import React, { useRef, useState } from 'react';
import { Loader2, Mail, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { emailAuthError, resendConfirmation, submitEmailAuth, type EmailAuthMode } from '@/lib/auth/emailAuth';

export function EmailAuthForm() {
  const [mode, setMode] = useState<EmailAuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  const run = async (resend = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      if (resend) {
        await resendConfirmation(email);
        setMessage('Si la cuenta está pendiente de confirmación, recibirás un enlace. Revisa también el correo no deseado.');
      } else {
        const outcome = await submitEmailAuth(mode, email, password);
        setPassword('');
        setMessage(outcome === 'confirmation_required'
          ? 'Revisa tu correo y abre el enlace de confirmación antes de iniciar sesión. Si ya tenías cuenta, inicia sesión o recupera la contraseña.'
          : outcome === 'reset_sent'
            ? 'Si existe una cuenta con ese correo, recibirás un enlace para cambiar la contraseña. Revisa también el correo no deseado.'
            : 'Sesión iniciada correctamente.');
      }
    } catch (error) {
      setFailed(true);
      setMessage(emailAuthError(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const changeMode = (next: EmailAuthMode) => {
    setMode(next);
    setPassword('');
    setMessage('');
  };

  return (
    <form onSubmit={(event: React.FormEvent) => { event.preventDefault(); void run(); }} className="space-y-3 text-[var(--instrument-ink)]">
      <h3 className="text-sm font-bold">{mode === 'signup' ? 'Crear cuenta' : mode === 'forgot' ? 'Recuperar contraseña' : 'Iniciar sesión'}</h3>
      <div className="space-y-1">
        <label htmlFor="account-email" className="text-xs text-[var(--instrument-muted)]">Correo electrónico</label>
        <input id="account-email" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} disabled={busy}
          className="w-full rounded-md border border-[var(--instrument-line)] bg-[var(--instrument-bg)] p-2 text-sm" />
      </div>
      {mode !== 'forgot' && <div className="space-y-1">
        <label htmlFor="account-password" className="text-xs text-[var(--instrument-muted)]">Contraseña</label>
        <input id="account-password" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required value={password} onChange={e => setPassword(e.target.value)} disabled={busy}
          className="w-full rounded-md border border-[var(--instrument-line)] bg-[var(--instrument-bg)] p-2 text-sm" />
      </div>}
      {message && <p role={failed ? 'alert' : 'status'} className="text-xs leading-relaxed text-[var(--instrument-ink)]">{message}</p>}
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : mode === 'forgot' ? <Mail className="h-4 w-4" /> : <LogIn className="h-4 w-4" />}
        {busy ? 'Procesando…' : mode === 'signup' ? 'CREAR CUENTA' : mode === 'forgot' ? 'ENVIAR ENLACE' : 'INICIAR SESIÓN'}
      </Button>
      <div className="flex flex-col gap-1">
        {mode === 'signin' && <Button variant="ghost" disabled={busy} onClick={() => changeMode('forgot')}>Olvidé mi contraseña</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => changeMode(mode === 'signin' ? 'signup' : 'signin')}>
          {mode === 'signin' ? '¿No tienes cuenta? Regístrate aquí' : 'Volver a iniciar sesión'}
        </Button>
        {mode !== 'forgot' && <Button variant="outline" disabled={busy || !email.trim()} onClick={() => {
          const input = document.getElementById('account-email');
          if (input instanceof HTMLInputElement && input.reportValidity()) void run(true);
        }}><Mail className="h-4 w-4" />Reenviar confirmación</Button>}
      </div>
    </form>
  );
}