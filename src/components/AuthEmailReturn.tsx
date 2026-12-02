import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { clearRecovery, initialEmailLinkReturn, rememberRecovery } from '@/lib/auth/emailLinkReturn';

export function AuthEmailReturn() {
  const navigate = useNavigate();
  const handled = useRef(false);
  useEffect(() => {
    let active = true;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Never call Auth from its own state-change listener.
      if (event === 'PASSWORD_RECOVERY' && session?.user) {
        rememberRecovery(session.user.id);
        navigate('/reset-password', { replace: true });
      } else if (event === 'SIGNED_OUT') clearRecovery();
    });
    if (initialEmailLinkReturn && !handled.current) {
      // Let the SDK consume the URL first; navigation must not erase its tokens.
      const finish = () => {
        if (!active || handled.current) return;
        handled.current = true;
        navigate(initialEmailLinkReturn === 'recovery' ? '/reset-password' : '/auth/confirm', { replace: true });
      };
      void supabase.auth.getUser().then(finish).catch(finish);
    }
    return () => { active = false; subscription.unsubscribe(); };
  }, [navigate]);
  return null;
}