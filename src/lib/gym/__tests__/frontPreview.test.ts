import { describe, expect, it } from 'vitest';
import {
  FEEDBACK_LATENCY_BUDGET_MS,
  FRONT_BPM_TRACK_MIN_BEATS,
  FRONT_PREVIEW_LENS_FRAC,
  FRONT_PREVIEW_LENS_RADIUS,
  FRONT_PREVIEW_OVAL_H,
  FRONT_PREVIEW_OVAL_W,
  FRONT_PULSE_BPM_MAX,
  FRONT_PULSE_BPM_MIN,
  FRONT_RR_MAX_MS,
  FRONT_RR_MIN_MS,
  FrontPulseTracker,
  formatLatencyChip,
  measureFeedbackLatency,
  resolveFrontBpmDisplay,
  resolveFrontPreviewGeometry,
  resolveLatencyVerdict,
  resolveSmartPulseAnim,
} from '../frontPreview';

describe('frontPreview — previsualización ampliada frontal', () => {
  it('la geometría ampliada supera a la anterior (220×280, lente 88)', () => {
    const g = resolveFrontPreviewGeometry(390);
    expect(g.ovalW).toBeGreaterThanOrEqual(FRONT_PREVIEW_OVAL_W);
    expect(FRONT_PREVIEW_OVAL_W).toBeGreaterThan(220);
    expect(FRONT_PREVIEW_OVAL_H).toBeGreaterThan(280);
    expect(FRONT_PREVIEW_LENS_RADIUS).toBeGreaterThan(88);
    expect(g.lensRadius).toBeGreaterThan(88);
  });

  it('en viewports estrechos encoge sin recortar ni devolver <= 0', () => {
    const g = resolveFrontPreviewGeometry(240);
    expect(g.ovalW).toBeGreaterThan(0);
    expect(g.ovalH).toBeGreaterThan(0);
    expect(g.ovalW).toBeLessThan(FRONT_PREVIEW_OVAL_W);
    expect(g.lensRadius).toBeGreaterThanOrEqual(48);
  });

  it('la lente canvas respeta la fracción premium del plot (FRONT_PREVIEW_LENS_FRAC)', () => {
    const g = resolveFrontPreviewGeometry(390, 336, 300);
    expect(g.lensRadius).toBeLessThanOrEqual(FRONT_PREVIEW_LENS_RADIUS);
    expect(g.lensRadius).toBe(Math.min(FRONT_PREVIEW_LENS_RADIUS, Math.floor(300 * FRONT_PREVIEW_LENS_FRAC)));
  });
});

describe('frontPreview — animación inteligente (solo latido real)', () => {
  const base = {
    hasRealBeat: true,
    sqi: 75,
    coherence: 0.7,
    coherenceWarm: true,
    kalmanBpm: 72,
    reducedMotion: false,
    nowMs: 10000,
    lastBeatMs: 9950,
  };

  it('con latido real y SQI válido hay pulso visible', () => {
    const out = resolveSmartPulseAnim(base);
    expect(out.shouldAnimate).toBe(true);
    expect(out.pulse).toBeGreaterThan(0);
    expect(out.reason).toBe('latido real confirmado');
    expect(out.scale).toBeGreaterThan(1);
  });

  it('SIN latido real medido no hay animación (frontera anti-lectura-falsa)', () => {
    const out = resolveSmartPulseAnim({ ...base, lastBeatMs: 0 });
    expect(out.shouldAnimate).toBe(false);
    expect(out.pulse).toBe(0);
  });

  it('con reduced-motion la animación se congela', () => {
    const out = resolveSmartPulseAnim({ ...base, reducedMotion: true });
    expect(out.shouldAnimate).toBe(false);
    expect(out.scale).toBe(1);
  });

  it('con SQI bajo y sin marcador de pico no se anima (puerta SQI>=30)', () => {
    const out = resolveSmartPulseAnim({ ...base, sqi: 18, hasRealBeat: false });
    expect(out.shouldAnimate).toBe(false);
    expect(out.pulse).toBe(0);
  });

  it('con SQI no creíble (NaN) y sin marcador no se anima', () => {
    const out = resolveSmartPulseAnim({ ...base, sqi: Number.NaN, hasRealBeat: false });
    expect(out.shouldAnimate).toBe(false);
  });

  it('con pulso fuera de rango fisiológico se rechaza', () => {
    expect(resolveSmartPulseAnim({ ...base, kalmanBpm: 250 }).shouldAnimate).toBe(false);
    expect(resolveSmartPulseAnim({ ...base, kalmanBpm: 20 }).shouldAnimate).toBe(false);
  });

  it('el pulso decae con el tiempo hasta reposo', () => {
    const fresh = resolveSmartPulseAnim(base);
    const late = resolveSmartPulseAnim({ ...base, nowMs: base.nowMs + 3000 });
    expect(late.shouldAnimate).toBe(false);
    expect(late.pulse).toBe(0);
    expect(fresh.pulse).toBeGreaterThan(late.pulse);
  });

  it('sin coherencia cálida el pulso se atenúa pero sigue si hay SQI', () => {
    const cold = resolveSmartPulseAnim({ ...base, coherenceWarm: false, coherence: 0.1 });
    const warm = resolveSmartPulseAnim(base);
    expect(cold.shouldAnimate).toBe(true);
    expect(cold.pulse).toBeLessThan(warm.pulse);
  });

  it('el marcador de pico sostiene la puerta SQI durante un dip de un frame (anti-parpadeo)', () => {
    const dippedWithMarker = resolveSmartPulseAnim({ ...base, sqi: 12, hasRealBeat: true });
    expect(dippedWithMarker.shouldAnimate).toBe(true);
    const dippedNoMarker = resolveSmartPulseAnim({ ...base, sqi: 12, hasRealBeat: false });
    expect(dippedNoMarker.shouldAnimate).toBe(false);
    const garbageWithMarker = resolveSmartPulseAnim({ ...base, sqi: Number.NaN, hasRealBeat: true });
    expect(garbageWithMarker.shouldAnimate).toBe(true);
  });

  it('el pico activo NUNCA salta las barreras anti-lectura-falsa', () => {
    expect(resolveSmartPulseAnim({ ...base, hasRealBeat: true, reducedMotion: true }).shouldAnimate).toBe(false);
    expect(resolveSmartPulseAnim({ ...base, hasRealBeat: true, kalmanBpm: 250 }).shouldAnimate).toBe(false);
    expect(resolveSmartPulseAnim({ ...base, hasRealBeat: true, kalmanBpm: 20 }).shouldAnimate).toBe(false);
    expect(resolveSmartPulseAnim({ ...base, hasRealBeat: true, lastBeatMs: 0 }).shouldAnimate).toBe(false);
    expect(resolveSmartPulseAnim({ ...base, hasRealBeat: true, nowMs: Number.NaN }).shouldAnimate).toBe(false);
  });

  it('en el instante del latido (age 0) el pulso es máximo: el edge popa a plena escala', () => {
    const edge = resolveSmartPulseAnim({ ...base, nowMs: base.lastBeatMs });
    expect(edge.pulse).toBeCloseTo(1, 6);
    expect(edge.scale).toBeCloseTo(1.045, 6);
  });
});

describe('frontPreview — latencia de retroalimentación', () => {
  it('mide el retardo detección→presentación con el mismo reloj', () => {
    expect(measureFeedbackLatency(1000, 1042)).toBe(42);
  });

  it('rechaza relojes inválidos con -1 (nunca un número falso)', () => {
    expect(measureFeedbackLatency(1042, 1000)).toBe(-1);
    expect(measureFeedbackLatency(Number.NaN, 1000)).toBe(-1);
    expect(measureFeedbackLatency(0, 1000)).toBe(-1);
  });

  it('veredicto OK dentro del presupuesto de 100 ms', () => {
    const v = resolveLatencyVerdict(42);
    expect(v.ok).toBe(true);
    expect(v.budgetMs).toBe(FEEDBACK_LATENCY_BUDGET_MS);
    expect(v.label).toBe('LATENCIA OK');
  });

  it('latencia de un frame a 30 fps (~33 ms) queda dentro del presupuesto', () => {
    expect(resolveLatencyVerdict(33).ok).toBe(true);
  });

  it('latencia alta avisa y la crítica pide reiniciar', () => {
    expect(resolveLatencyVerdict(150).ok).toBe(false);
    expect(resolveLatencyVerdict(150).label).toContain('ALTA');
    expect(resolveLatencyVerdict(350).label).toContain('CRÍTICA');
  });
});

describe('frontPreview — seguimiento de pulso (tracker)', () => {
  it('rastrea latidos reales a 75 bpm y estima la cadencia', () => {
    const t = new FrontPulseTracker();
    const t0 = 10000;
    for (let i = 0; i < 6; i++) {
      const r = t.pushBeat(t0 + i * 800, 75);
      expect(r.accepted).toBe(true);
    }
    expect(t.getCount()).toBe(6);
    expect(t.getTrackedBpm()).toBeCloseTo(75, 0);
    expect(t.getLastBeatMs()).toBe(t0 + 5 * 800);
  });

  it('rechaza bpm fuera de 30–220 (nunca ajusta, descarta)', () => {
    const t = new FrontPulseTracker();
    expect(t.pushBeat(1000, 25).accepted).toBe(false);
    expect(t.pushBeat(1000, 250).accepted).toBe(false);
    expect(t.pushBeat(1000, Number.NaN).accepted).toBe(false);
    expect(FRONT_PULSE_BPM_MIN).toBe(30);
    expect(FRONT_PULSE_BPM_MAX).toBe(220);
  });

  it('rechaza marcas no monótonas e intervalos no fisiológicos', () => {
    const t = new FrontPulseTracker();
    expect(t.pushBeat(5000, 70).accepted).toBe(true);
    expect(t.pushBeat(5000, 70).accepted).toBe(false);
    expect(t.pushBeat(4000, 70).accepted).toBe(false);
    // 100 ms entre latidos = 600 bpm: imposible, se descarta.
    expect(t.pushBeat(5100, 70).accepted).toBe(false);
    expect(FRONT_RR_MIN_MS).toBe(Math.round(60000 / 220));
    expect(FRONT_RR_MAX_MS).toBe(Math.round(60000 / 30));
  });

  it('sigue el pulso cuando la FC sube (reposo → esfuerzo)', () => {
    const t = new FrontPulseTracker();
    let now = 20000;
    for (let i = 0; i < 4; i++) { t.pushBeat(now, 65); now += 923; }
    // Acelera a ~120 bpm (500 ms).
    for (let i = 0; i < 5; i++) { t.pushBeat(now, 120); now += 500; }
    expect(t.getTrackedBpm()).toBeGreaterThan(80);
  });
});

describe('frontPreview — chip de latencia con veredicto (formatLatencyChip)', () => {
  it('sin medición aún no pinta nada (sin dato no hay promesa)', () => {
    expect(formatLatencyChip(null)).toBeNull();
    expect(formatLatencyChip(undefined)).toBeNull();
  });

  it('dentro del presupuesto: texto corto en verde', () => {
    const chip = formatLatencyChip(87);
    expect(chip).not.toBeNull();
    expect(chip!.ok).toBe(true);
    expect(chip!.text).toBe('87 ms');
    expect(chip!.color).toContain('16, 185, 129');
    expect(chip!.ariaLabel).toContain('87 ms');
  });

  it('por encima del presupuesto avisa en ámbar con la palabra ALTA', () => {
    const chip = formatLatencyChip(148);
    expect(chip!.ok).toBe(false);
    expect(chip!.text).toContain('ALTA');
    expect(chip!.text).toContain('148');
    expect(chip!.color).toContain('245, 158, 11');
  });

  it('por encima de 200 ms pide reiniciar en rojo CRÍTICA', () => {
    const chip = formatLatencyChip(231);
    expect(chip!.ok).toBe(false);
    expect(chip!.text).toContain('CRÍTICA');
    expect(chip!.color).toContain('239, 68, 68');
  });

  it('el borde del presupuesto es exacto: 100 OK, 101 ALTA', () => {
    expect(formatLatencyChip(FEEDBACK_LATENCY_BUDGET_MS)!.ok).toBe(true);
    expect(formatLatencyChip(FEEDBACK_LATENCY_BUDGET_MS + 1)!.ok).toBe(false);
  });

  it('reloj inválido (−1/NaN/Infinity) se muestra como inválido, nunca como OK', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const chip = formatLatencyChip(bad);
      expect(chip).not.toBeNull();
      expect(chip!.ok).toBe(false);
      expect(chip!.text).toBe('MS ?');
      expect(chip!.color).toContain('148, 163, 184');
    }
  });
});

describe('frontPreview — BPM mostrado (resolveFrontBpmDisplay)', () => {
  it('con latidos suficientes la mediana de RR tiene precedencia sobre Kalman', () => {
    const d = resolveFrontBpmDisplay(72, 75, 6);
    expect(d).toEqual({ bpm: 75, source: 'RR_MEDIAN' });
  });

  it('sin latidos suficientes (o tracked inválido) usa Kalman', () => {
    expect(resolveFrontBpmDisplay(72, 75, 3)).toEqual({ bpm: 72, source: 'KALMAN' });
    expect(resolveFrontBpmDisplay(72, 300, 10)).toEqual({ bpm: 72, source: 'KALMAN' });
    expect(resolveFrontBpmDisplay(72, undefined, 10)).toEqual({ bpm: 72, source: 'KALMAN' });
  });

  it('el umbral de robustez exige 4 latidos (3 RR): la mediana de 1–2 no protege contra un espurio', () => {
    expect(FRONT_BPM_TRACK_MIN_BEATS).toBe(4);
    expect(resolveFrontBpmDisplay(72, 75, 4)!.source).toBe('RR_MEDIAN');
  });

  it('todo fuera del rango fisiológico ⇒ null (se rechaza, no se ajusta)', () => {
    expect(resolveFrontBpmDisplay(undefined, undefined, 0)).toBeNull();
    expect(resolveFrontBpmDisplay(25, 300, 10)).toBeNull();
    expect(resolveFrontBpmDisplay(Number.NaN, Number.NaN, 10)).toBeNull();
  });

  it('acepta los extremos fisiológicos exactos (30 y 220)', () => {
    expect(resolveFrontBpmDisplay(30, undefined, 0)).toEqual({ bpm: 30, source: 'KALMAN' });
    expect(resolveFrontBpmDisplay(220, undefined, 0)).toEqual({ bpm: 220, source: 'KALMAN' });
  });
});
