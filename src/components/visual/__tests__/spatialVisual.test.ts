import { describe, it, expect } from "vitest";
import { mapSignalToUniforms, mapDensityToDim } from "@/components/visual/SpatialBackdrop";
import { springStep } from "@/hooks/useSpringPress";

describe("mapSignalToUniforms (límites de dominio)", () => {
  it("sujeta calidad a [0,1] y mezcla modo", () => {
    expect(mapSignalToUniforms(80, "finger")).toEqual({ sqi01: 0.8, modeMix: 0 });
    expect(mapSignalToUniforms(50, "gym")).toEqual({ sqi01: 0.5, modeMix: 1 });
    expect(mapSignalToUniforms(-10, "finger").sqi01).toBe(0);
    expect(mapSignalToUniforms(250, "gym").sqi01).toBe(1);
    expect(mapSignalToUniforms(Number.NaN, "finger").sqi01).toBe(0);
  });
});

describe("mapDensityToDim (Calm UI adaptativa)", () => {
  it("focus atenúa el fondo, search respira, idle pleno", () => {
    expect(mapDensityToDim("focus")).toBeLessThan(mapDensityToDim("search"));
    expect(mapDensityToDim("search")).toBeLessThan(mapDensityToDim("idle"));
    expect(mapDensityToDim("idle")).toBe(1);
  });
});
describe("springStep (integrador de muelle)", () => {
  it("converge al objetivo sin explotar", () => {
    let s = { x: 1, v: 0 };
    for (let i = 0; i < 240; i++) s = springStep(s, 0.94, 1 / 60);
    expect(s.x).toBeCloseTo(0.94, 2);
    expect(Number.isFinite(s.x) && Number.isFinite(s.v)).toBe(true);
  });
  it("vuelve al reposo con sobreoscilación contenida", () => {
    let s = { x: 0.94, v: 0 };
    let min = Infinity;
    for (let i = 0; i < 240; i++) {
      s = springStep(s, 1, 1 / 60);
      if (s.x < min) min = s.x;
    }
    expect(s.x).toBeCloseTo(1, 2);
    // La sobreoscilación no hunde la escala bajo 0.90 (sin mareo visual).
    expect(min).toBeGreaterThan(0.9);
  });
  it("sujeta dt degenerado", () => {
    const s = springStep({ x: 1, v: 0 }, 0.94, 5);
    expect(Number.isFinite(s.x) && Number.isFinite(s.v)).toBe(true);
  });
});
