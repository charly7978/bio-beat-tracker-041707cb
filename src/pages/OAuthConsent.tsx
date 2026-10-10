import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

type OAuthClient = { name?: string; client_name?: string } | null;
type OAuthData = {
  redirect_url?: string;
  redirect_to?: string;
  client?: OAuthClient;
};
type OAuthResult = { data: OAuthData | null; error: { message: string } | null };
type OAuthApi = {
  getAuthorizationDetails: (id: string) => Promise<OAuthResult>;
  approveAuthorization: (id: string) => Promise<OAuthResult>;
  denyAuthorization: (id: string) => Promise<OAuthResult>;
};
const oauth = () => (supabase.auth as unknown as { oauth: OAuthApi }).oauth;

export default function OAuthConsent() {
  const [params] = useSearchParams();
  const authorizationId = params.get("authorization_id") ?? "";
  const [details, setDetails] = useState<OAuthData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!authorizationId) return setError("Falta authorization_id");
      const { data: sess } = await supabase.auth.getSession();
      if (!sess.session) return active && setNeedsLogin(true);
      setNeedsLogin(false);
      const { data, error } = await oauth().getAuthorizationDetails(authorizationId);
      if (!active) return;
      if (error) return setError(error.message);
      const immediate = data?.redirect_url ?? data?.redirect_to;
      if (immediate && !data?.client) { window.location.href = immediate; return; }
      setDetails(data);
    })();
    return () => { active = false; };
  }, [authorizationId, reload]);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) return setError(error.message);
    setError(null);
    setReload((n) => n + 1);
  }

  async function decide(approve: boolean) {
    setBusy(true);
    const { data, error } = approve
      ? await oauth().approveAuthorization(authorizationId)
      : await oauth().denyAuthorization(authorizationId);
    if (error) { setBusy(false); return setError(error.message); }
    const target = data?.redirect_url ?? data?.redirect_to;
    if (!target) { setBusy(false); return setError("El servidor no devolvió una redirección."); }
    window.location.href = target;
  }

  const box = "min-h-screen flex items-center justify-center bg-background text-foreground p-6";
  const card = "w-full max-w-sm space-y-4 rounded-lg border border-border bg-card p-6";
  const btn = "w-full rounded-md px-4 py-2 font-medium disabled:opacity-50";

  if (needsLogin) {
    return (
      <main className={box}>
        <form onSubmit={signIn} className={card}>
          <h1 className="text-lg font-semibold">Inicia sesión para continuar</h1>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <input className="w-full rounded-md border border-input bg-background px-3 py-2" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <input className="w-full rounded-md border border-input bg-background px-3 py-2" type="password" placeholder="Contraseña" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button disabled={busy} className={`${btn} bg-primary text-primary-foreground`}>Entrar</button>
        </form>
      </main>
    );
  }
  if (error) return <main className={box}><p>No se pudo cargar la solicitud: {error}</p></main>;
  if (!details) return <main className={box}><p>Cargando…</p></main>;
  const name = details.client?.name ?? details.client?.client_name ?? "una aplicación";
  return (
    <main className={box}>
      <div className={card}>
        <h1 className="text-lg font-semibold">Conectar {name} a tu cuenta</h1>
        <p className="text-sm text-muted-foreground">{name} podrá leer tus mediciones en tu nombre.</p>
        <button disabled={busy} onClick={() => decide(true)} className={`${btn} bg-primary text-primary-foreground`}>Aprobar</button>
        <button disabled={busy} onClick={() => decide(false)} className={`${btn} border border-border`}>Rechazar</button>
      </div>
    </main>
  );
}
