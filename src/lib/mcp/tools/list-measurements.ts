import { defineTool, ToolError } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { supabaseForUser } from "../supabase";

export default defineTool({
  name: "list_measurements",
  title: "Listar mediciones",
  description: "Devuelve las mediciones de signos vitales más recientes del usuario conectado.",
  inputSchema: {
    limit: z.number().int().min(1).max(100).default(20).describe("Cantidad máxima de mediciones."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ limit }, ctx) => {
    if (!ctx.isAuthenticated()) throw new ToolError("No autenticado");
    const { data, error } = await supabaseForUser(ctx)
      .from("measurements")
      .select("id, measured_at, heart_rate, spo2, systolic, diastolic, arrhythmia_count, quality, signal_quality_index, measurement_confidence, rmssd, sdnn, pnn50")
      .order("measured_at", { ascending: false })
      .limit(limit);
    if (error) throw new ToolError(error.message);
    const measurements = (data ?? []).map((m) => ({
      id: m.id,
      measured_at: m.measured_at,
      heart_rate: m.heart_rate,
      spo2_experimental: m.spo2,
      systolic_experimental: m.systolic,
      diastolic_experimental: m.diastolic,
      arrhythmia_count: m.arrhythmia_count,
      quality: m.quality,
      signal_quality_index: m.signal_quality_index,
      confidence: m.measurement_confidence,
      rmssd: m.rmssd,
      sdnn: m.sdnn,
      pnn50: m.pnn50,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(measurements) }],
      structuredContent: { measurements },
    };
  },
});
