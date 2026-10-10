import { defineTool, ToolError } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { supabaseForUser } from "../supabase";

export default defineTool({
  name: "measurement_summary",
  title: "Resumen de mediciones",
  description: "Calcula promedios, mínimos y máximos de frecuencia cardíaca del usuario en los últimos N días.",
  inputSchema: {
    days: z.number().int().min(1).max(365).default(30).describe("Ventana en días."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ days }, ctx) => {
    if (!ctx.isAuthenticated()) throw new ToolError("No autenticado");
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const { data, error } = await supabaseForUser(ctx)
      .from("measurements")
      .select("heart_rate, quality")
      .gte("measured_at", since);
    if (error) throw new ToolError(error.message);
    const hr = (data ?? []).map((m) => m.heart_rate).filter((v) => v > 0);
    const summary = {
      days,
      count: data?.length ?? 0,
      heart_rate_avg: hr.length ? hr.reduce((a, b) => a + b, 0) / hr.length : null,
      heart_rate_min: hr.length ? Math.min(...hr) : null,
      heart_rate_max: hr.length ? Math.max(...hr) : null,
    };
    return { content: [{ type: "text", text: JSON.stringify(summary) }], structuredContent: { summary } };
  },
});
