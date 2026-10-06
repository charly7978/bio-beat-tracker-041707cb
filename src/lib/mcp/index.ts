import { auth, defineMcp } from "@lovable.dev/mcp-js";
import listMeasurements from "./tools/list-measurements";
import measurementSummary from "./tools/measurement-summary";

const projectRef = import.meta.env.VITE_SUPABASE_PROJECT_ID ?? "project-ref-unset";

export default defineMcp({
  name: "respuestamedica",
  title: "RespuestaMedica",
  version: "0.1.0",
  instructions:
    "Herramientas de lectura sobre las mediciones PPG del usuario conectado. Usa `list_measurements` para ver las últimas mediciones y `measurement_summary` para estadísticas de frecuencia cardíaca. SpO2 y presión arterial son estimaciones experimentales, no clínicas.",
  auth: auth.oauth.issuer({
    issuer: `https://${projectRef}.supabase.co/auth/v1`,
    acceptedAudiences: "authenticated",
  }),
  tools: [listMeasurements, measurementSummary],
});
