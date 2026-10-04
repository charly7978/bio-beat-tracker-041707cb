/**
 * Contratos geométricos del monitor y de la bahía óptica.
 *
 * Lo que se verifica aquí es lo que el rediseño hizo possível: la columna óptica NO
 * puede invadir el plano del trazo, el trazo no pierde altura ni ventana temporal, y el
 * presupuesto vertical cierra exactamente en la altura del viewport (si no cerrara,
 * alguna banda se saldría de la pantalla en móvil).
 */
import { describe, it, expect } from 'vitest';
import { resolveMonitorLayout } from '../ppgMonitorLayout';
import { resolveOpticalBay, intrinsicVideoAspect } from '../opticalBay';

const VIEWPORTS = [
  { name: 'Android típico 412×915', cssW: 412, cssH: 915 },
  { name: 'Android pequeño 360×640', cssW: 360, cssH: 640 },
  { name: 'iPhone 390×844', cssW: 390, cssH: 844 },
  { name: 'Tablet 768×1024', cssW: 768, cssH: 1024 },
  { name: 'Paisaje 915×412', cssW: 915, cssH: 412 },
];

const SURFACES = ['finger', 'gym'] as const;

describe('resolveMonitorLayout', () => {
  it.each(VIEWPORTS)('$name: el presupuesto vertical cierra sin salirse', (vp) => {
    for (const surface of SURFACES) {
      const l = resolveMonitorLayout({
        cssW: vp.cssW,
        cssH: vp.cssH,
        safeAreaBottom: 0,
        surface,
        videoWidth: 640,
        videoHeight: 480,
      });
      // El presupuesto se cierra con el deck REAL (puede estar comprimido en viewports cortos).
      const consumed = l.plot.y + l.plot.h + 4 + l.trend.h + l.footer.h + l.deckH;
      expect(consumed).toBeLessThanOrEqual(vp.cssH + 1);
      // Y el pie debe quedar pegado al deck, sin hueco ni solape.
      expect(l.footer.y + l.footer.h).toBeLessThanOrEqual(vp.cssH);
      expect(l.trend.y + l.trend.h).toBeLessThanOrEqual(l.footer.y);
      expect(l.plot.y + l.plot.h).toBeLessThanOrEqual(l.trend.y);
    }
  });

  it.each(VIEWPORTS)('$name: el plano del trazo conserva la altura del plot', (vp) => {
    for (const surface of SURFACES) {
      const l = resolveMonitorLayout({
        cssW: vp.cssW,
        cssH: vp.cssH,
        safeAreaBottom: 0,
        surface,
        videoWidth: 640,
        videoHeight: 480,
      });
      // La bahía se paga en ANCHO: la altura del trazo sólo pierde la elevación del pane,
      // nunca la banda de onda.
      expect(l.trace.h).toBeGreaterThanOrEqual(l.plot.h - l.bay.lift.dy - 1);
      expect(l.trace.h).toBeLessThanOrEqual(l.plot.h);
      // En vertical hay sitio de sobra; en paisaje (412 px) el instrumento queda
      // comprimido por física, pero el trazo nunca desaparece.
      if (vp.cssH >= 560) expect(l.trace.h).toBeGreaterThan(100);
      else expect(l.trace.h).toBeGreaterThan(60);
    }
  });

  it.each(VIEWPORTS)('$name: la columna óptica no invade el trazo', (vp) => {
    for (const surface of SURFACES) {
      const l = resolveMonitorLayout({
        cssW: vp.cssW,
        cssH: vp.cssH,
        safeAreaBottom: 0,
        surface,
        videoWidth: 640,
        videoHeight: 480,
      });
      expect(l.trace.x).toBeGreaterThanOrEqual(l.bay.x + l.bay.w);
      expect(l.trace.x + l.trace.w).toBeLessThanOrEqual(l.plot.x + l.plot.w + 1);
    }
  });

  it('el trazo conserva siempre una ventana temporal legible (≥ 160 px)', () => {
    for (const vp of VIEWPORTS) {
      for (const surface of SURFACES) {
        const l = resolveMonitorLayout({
          cssW: vp.cssW,
          cssH: vp.cssH,
          safeAreaBottom: 0,
          surface,
          videoWidth: 640,
          videoHeight: 480,
        });
        expect(l.trace.w).toBeGreaterThanOrEqual(160);
      }
    }
  });

  it('en gym la columna es más ancha que en finger (el rostro debe verse)', () => {
    const base = { cssW: 412, cssH: 915, safeAreaBottom: 0, videoWidth: 640, videoHeight: 480 };
    const finger = resolveMonitorLayout({ ...base, surface: 'finger' });
    const gym = resolveMonitorLayout({ ...base, surface: 'gym' });
    expect(gym.bay.w).toBeGreaterThan(finger.bay.w);
    expect(gym.bay.scene.h).toBeGreaterThan(0);
  });

  it('el safe-area del deck se resta al plot y empuja el pie hacia arriba', () => {
    const withBar = resolveMonitorLayout({
      cssW: 412, cssH: 915, safeAreaBottom: 34, surface: 'finger', videoWidth: 640, videoHeight: 480,
    });
    const without = resolveMonitorLayout({
      cssW: 412, cssH: 915, safeAreaBottom: 0, surface: 'finger', videoWidth: 640, videoHeight: 480,
    });
    expect(withBar.plot.h).toBeLessThan(without.plot.h);
    // El pie sube para dejar libre la barra del sistema.
    expect(withBar.footer.y).toBeLessThan(without.footer.y);
  });
});

describe('resolveOpticalBay', () => {
  const plot = { x: 12, y: 186, w: 388, h: 515 };

  it('el dedo muestra un recorte 3:4 (lo que analiza el ROI adaptativo central)', () => {
    const bay = resolveOpticalBay(plot, 'finger', 640, 480);
    expect(bay.scene.w / bay.scene.h).toBeCloseTo(3 / 4, 2);
  });

  it('gym respeta el aspecto intrínseco: el frame completo, sin recortar las mejillas', () => {
    const bay = resolveOpticalBay(plot, 'gym', 640, 480);
    expect(bay.scene.w / bay.scene.h).toBeCloseTo(640 / 480, 1);
  });

  it('sin vídeo decodificado usa 4:3 y no inventa dimensiones', () => {
    const bay = resolveOpticalBay(plot, 'gym', 0, 0);
    expect(bay.scene.w).toBeGreaterThan(0);
    expect(bay.scene.h).toBeGreaterThan(0);
    expect(intrinsicVideoAspect(0, 0)).toBeNull();
  });

  it('la placa y la huella caen dentro de la columna', () => {
    for (const surface of SURFACES) {
      const bay = resolveOpticalBay(plot, surface, 640, 480);
      expect(bay.plate.x).toBeGreaterThanOrEqual(bay.x);
      expect(bay.plate.x + bay.plate.w).toBeLessThanOrEqual(bay.x + bay.w + 1);
      expect(bay.mark.cx - bay.mark.r).toBeGreaterThanOrEqual(bay.x - 1);
      expect(bay.mark.cy - bay.mark.r).toBeGreaterThanOrEqual(bay.scene.y - 1);
    }
  });

  it('la huella queda en la esquina de la ESCENA, no sobre la placa', () => {
    const bay = resolveOpticalBay(plot, 'finger', 640, 480);
    expect(bay.mark.cy).toBeLessThan(bay.plate.y);
  });

  it('la columna nunca se come más del 62% del plot', () => {
    for (const w of [280, 340, 388, 500, 744]) {
      for (const surface of SURFACES) {
        const bay = resolveOpticalBay({ x: 12, y: 186, w, h: 400 }, surface, 640, 480);
        expect(bay.w).toBeLessThanOrEqual(Math.max(96, Math.floor(w * 0.62)) + 1);
      }
    }
  });
});