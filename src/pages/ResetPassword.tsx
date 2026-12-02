import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { emailAuthError } from '@/lib/auth/emailAuth';
import { clearRecovery, hasRecoveryFor, initialEmailLinkReturn, rememberRecovery } from '@/lib/auth/emailLinkReturn';
import { EmailAuthForm } from '@/components/EmailAuthForm';

export default function ResetPassword() {
  const [ready, setReady] = useState(false);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState('');
  const [verificationVersion, setVerificationVersion] = useState(0);

  useEffect(() => {
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (active && event === 'PASSWORD_RECOVERY' && session?.user) {
        rememberRecovery(session.user.id);
        // Verification stays outside the locked Auth callback.
        setChecking(true);
        setVerificationVersion(version => version + 1);
      } else if (active && event === 'SIGNED_OUT') {
        clearRecovery();
        setReady(false);
      }
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data: { user }, error }) => {
      if (!active) return;
      const valid = !error && !!user && initialEmailLinkReturn !== 'error' &&
        (initialEmailLinkReturn === 'recovery' || hasRecoveryFor(user.id));
      if (valid && user) rememberRecovery(user.id);
      setReady(valid);
      setChecking(false);
    }).catch(() => { if (active) { setReady(false); setChecking(false); } });
    return () => { active = false; };
  }, [verificationVersion]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || pending.current) return;
    if (password !== confirmation) { setMessage('Las contraseñas no coinciden.'); return; }
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setPassword('');
      setConfirmation('');
      setDone(true);
      clearRecovery();
    } catch (error) { setMessage(emailAuthError(error)); }
    finally { pending.current = false; setBusy(false); }
  };

  return <main className="min-h-screen bg-[var(--instrument-bg)] px-5 py-12 text-[var(--instrument-ink)]">
    <div className="mx-auto max-w-sm space-y-5">
      <h1 className="text-xl font-bold">Nueva contraseña</h1>
      {checking ? <p role="status">Verificando enlace…</p> : done ? <p role="status">Contraseña actualizada correctamente.</p> : !ready ?
        <><p role="alert">El enlace no es válido o ha vencido. Solicita uno nuevo con «Olvidé mi contraseña».</p><EmailAuthForm /></> :
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-sm">Nueva contraseña
            <input aria-label="Nueva contraseña" type="password" autoComplete="new-password" required value={password} disabled={busy} onChange={e => setPassword(e.target.value)} className="mt-1 w-full rounded-md border border-[var(--instrument-line)] bg-[var(--instrument-surface)] p-3" />
          </label>
          <label className="block text-sm">Repetir contraseña
            <input aria-label="Repetir contraseña" type="password" autoComplete="new-password" required value={confirmation} disabled={busy} onChange={e => setConfirmation(e.target.value)} className="mt-1 w-full rounded-md border border-[var(--instrument-line)] bg-[var(--instrument-surface)] p-3" />
          </label>
          {message && <p role="alert" className="text-sm">{message}</p>}
          <Button type="submit" disabled={busy} className="w-full">{busy ? 'Guardando…' : 'GUARDAR CONTRASEÑA'}</Button>
        </form>}
      <Link to="/" className="inline-block text-sm text-[var(--instrument-accent)] underline">Volver a Bio Beat Tracker</Link>
    </div>
  </main>;
}