import { supabase } from '@/integrations/supabase/client';

export type EmailAuthMode = 'signin' | 'signup' | 'forgot';

export async function submitEmailAuth(mode: EmailAuthMode, email: string, password: string) {
  const address = email.trim();
  if (mode === 'forgot') {
    const { error } = await supabase.auth.resetPasswordForEmail(address, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    if (error) throw error;
    return 'reset_sent' as const;
  }
  if (mode === 'signup') {
    const { data, error } = await supabase.auth.signUp({
      email: address, password,
      options: { emailRedirectTo: window.location.origin },
    });
    if (error) throw error;
    return data.session ? 'signed_in' as const : 'confirmation_required' as const;
  }
  const { error } = await supabase.auth.signInWithPassword({ email: address, password });
  if (error) throw error;
  return 'signed_in' as const;
}

export async function resendConfirmation(email: string) {
  const { error } = await supabase.auth.resend({
    type: 'signup', email: email.trim(),
    options: { emailRedirectTo: window.location.origin },
  });
  if (error) throw error;
}

export function emailAuthError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  switch (code) {
    case 'email_not_confirmed': return 'Falta confirmar tu correo. Abre el enlace recibido o reenvía la confirmación.';
    case 'invalid_credentials': return 'El correo o la contraseña no son correctos. Si olvidaste la contraseña, puedes recuperarla.';
    case 'user_already_exists': return 'No se pudo crear la cuenta. Intenta iniciar sesión o recuperar la contraseña.';
    case 'weak_password': return 'La contraseña no cumple los requisitos de seguridad. Elige una más larga y diferente.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit': return 'Se hicieron demasiados intentos. Espera unos minutos antes de volver a intentar.';
    case 'signup_disabled': return 'El registro está deshabilitado temporalmente.';
    default: return 'No se pudo completar el acceso. Comprueba tu conexión y vuelve a intentar.';
  }
}