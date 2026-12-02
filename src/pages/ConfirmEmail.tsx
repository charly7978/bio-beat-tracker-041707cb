import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Mail } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { initialEmailLinkReturn } from '@/lib/auth/emailLinkReturn';
import { EmailAuthForm } from '@/components/EmailAuthForm';

export default function ConfirmEmail() {
  const [state, setState] = useState<'checking' | 'confirmed' | 'invalid'>('checking');
  useEffect(() => {
    let active = true;
    if (initialEmailLinkReturn === 'error') { setState('invalid'); return; }
    void supabase.auth.getUser().then(({ data: { user }, error }) => {
      if (active) setState(!error && user?.email_confirmed_at ? 'confirmed' : 'invalid');
    }).catch(() => { if (active) setState('invalid'); });
    return () => { active = false; };
  }, []);
  return <main className="min-h-screen bg-[var(--instrument-bg)] px-5 py-12 text-[var(--instrument-ink)]">
    <div className="mx-auto max-w-sm space-y-5">
      {state === 'confirmed' ? <CheckCircle2 className="h-8 w-8 text-[var(--instrument-accent)]" /> : <Mail className="h-8 w-8 text-[var(--instrument-muted)]" />}
      <h1 className="text-xl font-bold">Confirmación de correo</h1>
      {state === 'checking' ? <p role="status">Verificando tu cuenta…</p> : state === 'confirmed' ?
        <p role="status">Correo confirmado. Tu cuenta está lista y la sesión está iniciada.</p> :
        <><p role="alert" className="text-sm leading-relaxed">El enlace no es válido o ya venció. Inicia sesión si ya confirmaste tu correo o solicita otra confirmación.</p><EmailAuthForm /></>}
      <Link to="/" className="inline-block text-sm text-[var(--instrument-accent)] underline">Volver a Bio Beat Tracker</Link>
    </div>
  </main>;
}