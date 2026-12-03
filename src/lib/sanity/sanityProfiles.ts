import type { VitalsSanityOptions } from "./vitalsSanity";

export interface SanityProfile {
  id: string;
  label: string;
  description: string;
  options: Required<Omit<VitalsSanityOptions, "onVerdict">>;
}

export const SANITY_PROFILES: SanityProfile[] = [
  {
    id: "default",
    label: "Por defecto",
    description: "Balance general (30–220 BPM). Tolerancia a BPM estable real; el valor 0.05 anterior bloqueaba señales buenas.",
    options: { windowSize: 28, minSamples: 18, constantTolerance: 4.5, repetitiveStdMin: 0.04, min: 30, max: 220 },
  },
  {
    id: "strict",
    label: "Estricto (clínico)",
    description: "Tolerancias menores, rango fisiológico acotado (40–180 BPM).",
    options: { windowSize: 45, minSamples: 18, constantTolerance: 0.3, repetitiveStdMin: 0.08, min: 40, max: 180 },
  },
  {
    id: "permissive",
    label: "Permisivo (ejercicio/arritmia)",
    description: "Ventana corta y mayor tolerancia a oscilaciones (30–230 BPM).",
    options: { windowSize: 20, minSamples: 8, constantTolerance: 1.0, repetitiveStdMin: 0.02, min: 30, max: 230 },
  },
  {
    id: "research",
    label: "Investigación",
    description: "Ventana grande, rango amplio — ideal para análisis offline.",
    options: { windowSize: 60, minSamples: 24, constantTolerance: 0.8, repetitiveStdMin: 0.03, min: 25, max: 240 },
  },
];

/** Perfil efectivo por id; sin UI de selección el pipeline usa "default". */
export function resolveProfile(id: string = "default"): {
  profile: SanityProfile;
  effective: Required<Omit<VitalsSanityOptions, "onVerdict">>;
} {
  const profile = SANITY_PROFILES.find(p => p.id === id) ?? SANITY_PROFILES[0];
  return { profile, effective: profile.options };
}
