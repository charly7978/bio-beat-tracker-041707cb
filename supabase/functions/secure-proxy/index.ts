import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { createProxyHandler } from './handler.ts';

const apiUrl = Deno.env.get('SUPABASE_URL');
const publicKey = Deno.env.get('SUPABASE_ANON_KEY');

serve(async (req) => {
  if (!apiUrl || !publicKey) {
    return new Response(JSON.stringify({ error: 'Service unavailable' }), {
      status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const client = createClient(apiUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return createProxyHandler({
    apiUrl, publicKey, corsHeaders, forward: fetch,
    authenticate: async (token) => {
      const { data, error } = await client.auth.getUser(token);
      return !error && !!data.user;
    },
  })(req);
});
