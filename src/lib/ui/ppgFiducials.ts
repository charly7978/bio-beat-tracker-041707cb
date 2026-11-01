export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
  time: number;
}

export interface PhysiologicalFiducials {
  systolicPeaks: { idx: number; x: number; y: number; val: number; isArr: boolean; riseTimeMs: number }[];
  dicroticNotches: { idx: number; x: number; y: number; val: number }[];
  tidalWaves: { idx: number; x: number; y: number; val: number }[];
  diastolicTroughs: { idx: number; x: number; y: number; val: number }[];
  maxDvDt: number; // Velocidad sistólica máxima dV/dt [unidades/seg]
  reflectionIndex: number; // hD / hS (%)
}

/**
 * Análisis morfológico riguroso de la señal PPG basado en la 1ª derivada (VPG)
 * y 2ª derivada (APG) (Elgendi 2012, Charlton 2022).
 */
export function detectPhysiologicalFiducials(
  coords: WaveCoord[],
  midValue: number,
  safeRange: number
): PhysiologicalFiducials {
  const systolicPeaks: PhysiologicalFiducials['systolicPeaks'] = [];
  const dicroticNotches: PhysiologicalFiducials['dicroticNotches'] = [];
  const tidalWaves: PhysiologicalFiducials['tidalWaves'] = [];
  const diastolicTroughs: PhysiologicalFiducials['diastolicTroughs'] = [];
  let maxDvDt = 0;
  let lastTroughTime = 0;
  let lastSystolicVal = 0;
  let lastDiastolicVal = 0;

  const n = coords.length;
  if (n < 6) return { systolicPeaks, dicroticNotches, tidalWaves, diastolicTroughs, maxDvDt, reflectionIndex: 0 };

  // Derivadas discretas centrales filtradas
  for (let i = 2; i < n - 2; i++) {
    const cPrev2 = coords[i - 2];
    const cPrev = coords[i - 1];
    const cCurr = coords[i];
    const cNext = coords[i + 1];
    const cNext2 = coords[i + 2];

    const dt = Math.max(1, Math.abs(cNext.time - cPrev.time)) / 1000;
    const d1 = (cNext.val - cPrev.val) / (2 * Math.max(1e-4, dt));
    const d2 = (cNext.val - 2 * cCurr.val + cPrev.val) / Math.max(1e-6, dt * dt);

    if (d1 > maxDvDt && cCurr.val > midValue) {
      maxDvDt = d1;
    }

    // 1. Valle Diastólico (mínimo local)
    if (cCurr.val < cPrev.val && cCurr.val < cNext.val && cCurr.val < cPrev2.val && cCurr.val < cNext2.val && cCurr.val < midValue) {
      diastolicTroughs.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
      lastTroughTime = cCurr.time;
    }

    // 2. Pico Sistólico (máximo local principal)
    if (cCurr.val > cPrev.val && cCurr.val > cNext.val && cCurr.val > cPrev2.val && cCurr.val > cNext2.val && cCurr.val > midValue + safeRange * 0.08) {
      const riseTime = lastTroughTime > 0 ? Math.max(40, Math.min(300, cCurr.time - lastTroughTime)) : 110;
      systolicPeaks.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val, isArr: cCurr.isArr, riseTimeMs: riseTime });
      lastSystolicVal = cCurr.val;
    }

    // 3. Onda de Marea / Reflexión (Tidal Wave)
    const isTidal = d1 < -0.10 && d2 > 0.18 && cCurr.val > midValue + safeRange * 0.04 && cPrev.val < cPrev2.val;
    if (isTidal) {
      if (tidalWaves.length === 0 || Math.abs(tidalWaves[tidalWaves.length - 1].x - cCurr.x) > 16) {
        tidalWaves.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
      }
    }

    // 4. Muesca Dícrota (Dicrotic Notch)
    const isNotch = d1 < 0 && (cNext.val - cCurr.val) > (cCurr.val - cPrev.val) * 0.35 && cCurr.val > midValue - safeRange * 0.15;
    if (isNotch && systolicPeaks.length > 0 && (cCurr.x - systolicPeaks[systolicPeaks.length - 1].x) > 10) {
      if (dicroticNotches.length === 0 || Math.abs(dicroticNotches[dicroticNotches.length - 1].x - cCurr.x) > 18) {
        dicroticNotches.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        lastDiastolicVal = cCurr.val;
      }
    }
  }

  const reflectionIndex = lastSystolicVal > 0 ? Math.max(10, Math.min(95, Math.round((lastDiastolicVal / lastSystolicVal) * 100))) : 42;

  return { systolicPeaks, dicroticNotches, tidalWaves, diastolicTroughs, maxDvDt, reflectionIndex };
}
