import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { GatewayError, streamChatCompletion } from "npm:@lovable.dev/ai-gateway";
import type {} from "../_shared/ai-gateway/models.d.ts";
import { validateInput, type VitalSignsInput } from "./validation.ts";

function buildPrompt(v: VitalSignsInput): string {
  let vitalsText = `## Datos de Signos Vitales del Paciente\n`;
  if (v.heartRate !== undefined && v.heartRate > 0) vitalsText += `\n- **Frecuencia Cardíaca:** ${v.heartRate} BPM`;
  if (v.spo2 !== undefined && v.spo2 > 0) vitalsText += `\n- **SpO2 (Saturación de Oxígeno):** ${v.spo2}%`;
  if (v.systolic !== undefined && v.diastolic !== undefined && v.systolic > 0) {
    vitalsText += `\n- **Presión Arterial:** ${v.systolic}/${v.diastolic} mmHg`;
  }
  if (v.arrhythmiaCount !== undefined && v.arrhythmiaCount > 0) vitalsText += `\n- **Arritmias detectadas:** ${v.arrhythmiaCount}`;
  vitalsText += `\n- **Calidad de señal:** ${v.quality}%`;
  if (v.confidence) vitalsText += `\n- **Confianza de medición:** ${v.confidence}`;
  return vitalsText;
}

const SHARED_RULES = `Reglas obligatorias:
- Los datos son estimaciones por cámara PPG, no mediciones clínicas certificadas.
- Nunca inventes, completes, extrapoles ni calcules signos vitales no proporcionados.
- No diagnoses, no prescribas y no recomiendes medicación ni dosis.
- Ante valores anómalos, recomienda repetir en reposo y confirmar con el dispositivo clínico correspondiente.
- Si hay dolor de pecho, dificultad para respirar, desmayo, confusión, debilidad repentina o dificultad para hablar, recomienda buscar atención inmediata.
- Responde siempre en español, con empatía y sin alarmismo.`;

const FULL_PROMPT = `Eres un asistente de interpretación de signos vitales obtenidos por cámara de smartphone.
${SHARED_RULES}
Si la calidad de señal es baja, advierte que los datos pueden no ser confiables.
Usa exactamente estas secciones:
🫀 **Resumen General**
📊 **Análisis Detallado**
⚠️ **Alertas** (solo si hay valores fuera de rango)
💡 **Recomendaciones**
📋 **Nota Importante**
En Análisis Detallado puedes citar rangos generales de referencia, pero deja claro que no sustituyen la evaluación profesional.`;

const ALERT_PROMPT = `Eres el asistente de una alerta de medición por cámara. La interfaz ya muestra por separado las cifras exactas medidas.
${SHARED_RULES}
Escribe un único párrafo de como máximo 45 palabras con consejos generales relacionados con las lecturas anómalas.
PROHIBIDO escribir dígitos, cifras, porcentajes, rangos numéricos, dosis o cualquier número nuevo: las cifras ya están visibles en la interfaz.
No repitas los valores ni uses encabezados. No afirmes que la causa es una enfermedad.`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json", Allow: "POST, OPTIONS" },
    });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return jsonResponse({ error: "Unauthorized" }, 401);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !userData?.user) return jsonResponse({ error: "Unauthorized" }, 401);

    let body: unknown;
    try { body = await req.json(); } catch { return jsonResponse({ error: "Invalid JSON body" }, 400); }
    const validation = validateInput(body);
    if (!validation.valid || !validation.parsed) return jsonResponse({ error: validation.error }, 400);

    const input = validation.parsed;
    const alertMode = input.mode === "alert";
    const stream = await streamChatCompletion({
      model: "google/gemini-3-flash-preview",
      messages: [
        { role: "system", content: alertMode ? ALERT_PROMPT : FULL_PROMPT },
        { role: "user", content: `Interpreta únicamente estos datos medidos:\n${buildPrompt(input)}` },
      ],
    });

    let analysis = "";
    let refused = false;
    for await (const event of stream) {
      if (event.object !== "chat.completion.chunk") continue;
      for (const choice of event.choices) {
        if (choice.finish_reason === "content_filter" || choice.finish_reason === "error") refused = true;
        if (choice.delta.refusal) refused = true;
        if (typeof choice.delta.content === "string") analysis += choice.delta.content;
      }
    }
    analysis = analysis.trim();
    if (refused || !analysis) return jsonResponse({ error: "No se pudo generar un consejo seguro." }, 502);
    // Garantía del panel compacto: toda cifra visible procede de la medición, no del texto generado.
    if (alertMode && /\d/.test(analysis)) return jsonResponse({ error: "El consejo incluyó cifras no solicitadas." }, 502);

    return jsonResponse({ analysis, vitals: input, analyzedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof GatewayError) {
      console.error("AI gateway error", { code: error.code, status: error.httpStatus, ids: error.ids });
      if (error.code === "rate_limited") return jsonResponse({ error: "Demasiadas solicitudes, intenta de nuevo en unos segundos." }, 429);
      if (error.code === "payment_required") return jsonResponse({ error: "Créditos de IA agotados." }, 402);
      if (error.code === "request_rejected") return jsonResponse({ error: "La solicitud de análisis no fue aceptada." }, 400);
      return jsonResponse({ error: "El consejo de IA no está disponible ahora." }, 502);
    }
    console.error("analyze-vitals unhandled error", error instanceof Error ? error.name : "unknown");
    return jsonResponse({ error: "Error interno del servidor" }, 500);
  }
});
