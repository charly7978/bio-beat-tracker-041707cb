import React, { useEffect, useMemo, useRef } from 'react';
import { cappedDevicePixelRatio } from '@/lib/device/platform';
import { COLOR, TYPE, FONT } from '@/design/tokens';
import { rgba, mix } from '@/design/color';

interface PoincarePlotProps {
  rrIntervals: number[];
  width?: number;
  height?: number;
}

export const PoincarePlot: React.FC<PoincarePlotProps> = ({
  rrIntervals,
  width = 240,
  height = 240,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Cálculo puro de HRV fuera del effect para que el aria-label del canvas
  // pueda referenciar SD1/SD2 (fuente única, sin duplicación).
  const hrv = useMemo(() => {
    const validRR = rrIntervals.filter((rr) => rr >= 300 && rr <= 1500);
    const pairs: { x: number; y: number }[] = [];
    let minVal = Infinity;
    let maxVal = -Infinity;

    for (let i = 0; i < validRR.length - 1; i++) {
      const x = validRR[i];
      const y = validRR[i + 1];
      pairs.push({ x, y });
      minVal = Math.min(minVal, x, y);
      maxVal = Math.max(maxVal, x, y);
    }

    const n = pairs.length;
    let sumDiffSq = 0;
    let sumSumSq = 0;
    let sumX = 0;
    let sumY = 0;
    for (const p of pairs) {
      sumX += p.x;
      sumY += p.y;
    }
    const meanX = n > 0 ? sumX / n : 0;
    const meanY = n > 0 ? sumY / n : 0;

    for (const p of pairs) {
      const diff = p.x - p.y;
      const sumTerm = p.x + p.y - (meanX + meanY);
      sumDiffSq += diff * diff;
      sumSumSq += sumTerm * sumTerm;
    }

    return {
      validRR,
      pairs,
      minVal,
      maxVal,
      meanX,
      meanY,
      sd1: n > 1 ? Math.sqrt(sumDiffSq / (2 * (n - 1))) : 0,
      sd2: n > 1 ? Math.sqrt(sumSumSq / (2 * (n - 1))) : 0,
    };
  }, [rrIntervals]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Resolución por DPR capado único (1.5 nativo / 2.5 web, obj. N8).
    const dpr = cappedDevicePixelRatio();
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.scale(dpr, dpr);

    // Limpiar canvas
    ctx.fillStyle = COLOR.bg.hex;
    ctx.fillRect(0, 0, width, height);

    // Filtrar intervalos RR fisiológicos (ej. 300ms a 1500ms) — cálculo en hrv.
    const { validRR, pairs, meanX, meanY, sd1, sd2 } = hrv;

    if (validRR.length < 2) {
      // Dibujar estado de datos insuficientes
      ctx.fillStyle = rgba(COLOR.textDim.hex, 0.4);
      ctx.font = `${TYPE.MICRO}px ${FONT.sans}`;
      ctx.textAlign = 'center';
      ctx.fillText('Datos de ritmo insuficientes', width / 2, height / 2);
      ctx.fillText('para graficar Poincaré', width / 2, height / 2 + 16);
      return;
    }

    const minVal = hrv.minVal;
    const maxVal = hrv.maxVal;

    // Establecer límites de escala con margen
    const padding = 100; // ms
    const minScale = Math.max(300, minVal - padding);
    const maxScale = Math.min(1500, maxVal + padding);
    const range = maxScale - minScale;

    // Funciones de mapeo de ms a píxeles
    const plotMargin = 28;
    const plotW = width - plotMargin * 2;
    const plotH = height - plotMargin * 2;

    const toX = (val: number) => {
      const pct = (val - minScale) / range;
      return plotMargin + pct * plotW;
    };

    const toY = (val: number) => {
      const pct = (val - minScale) / range;
      // Invertir Y para que valores mayores estén arriba
      return plotMargin + (1 - pct) * plotH;
    };

    // 1. Dibujar cuadricula de fondo y límites
    ctx.strokeStyle = rgba(COLOR.border.hex, 0.25);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const val = minScale + (range / steps) * i;
      const x = toX(val);
      const y = toY(val);

      // Líneas verticales
      ctx.beginPath();
      ctx.moveTo(x, plotMargin);
      ctx.lineTo(x, height - plotMargin);
      ctx.stroke();

      // Líneas horizontales
      ctx.beginPath();
      ctx.moveTo(plotMargin, y);
      ctx.lineTo(width - plotMargin, y);
      ctx.stroke();

      // Etiquetas de los ejes
      ctx.fillStyle = COLOR.textDim.hex;
      ctx.font = `${TYPE.MICRO}px ${FONT.mono}`;
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(val)}`, x, height - plotMargin + 10);
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(val)}`, plotMargin - 4, y + 3);
      ctx.setLineDash([4, 4]);
    }
    ctx.setLineDash([]);

    // Dibujar etiquetas de los ejes
    ctx.font = `bold ${TYPE.MICRO}px ${FONT.sans}`;
    ctx.fillStyle = COLOR.textSecondary.hex;
    ctx.textAlign = 'center';
    ctx.fillText('RR n (ms)', width / 2, height - 4);
    ctx.save();
    ctx.translate(6, height / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('RR n+1 (ms)', 0, 0);
    ctx.restore();

    // 2. Dibujar Línea de Identidad (Identidad Diagonal x = y)
    ctx.strokeStyle = rgba(COLOR.textDim.hex, 0.15);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(toX(minScale), toY(minScale));
    ctx.lineTo(toX(maxScale), toY(maxScale));
    ctx.stroke();

    // 3. Métricas SD1/SD2 provienen de hrv (cálculo único, ver useMemo arriba).

    // 4. Dibujar Elipse de Confianza Poincaré (si hay suficientes puntos)
    if (pairs.length >= 4) {
      ctx.save();
      // El centro de la elipse es el centro geométrico de los puntos (meanX, meanY)
      const cx = toX(meanX);
      const cy = toY(meanY);

      // El ángulo de rotación de la elipse es siempre 45 grados (-pi/4 en coordenadas del canvas)
      ctx.translate(cx, cy);
      ctx.rotate(-Math.PI / 4);

      // Escalar ms a píxeles de longitud
      const pixelPerMs = plotW / range;
      const rx = sd2 * pixelPerMs; // Semieje mayor a lo largo de la diagonal (SD2)
      const ry = sd1 * pixelPerMs; // Semieje menor perpendicular (SD1)

      // Dibujar la elipse de dispersión
      ctx.strokeStyle = rgba(COLOR.vitalsHRV.hex, 0.4); // HRV
      ctx.fillStyle = rgba(COLOR.vitalsHRV.hex, 0.05);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

    // Mostrar valores SD1/SD2 en la esquina superior izquierda
    ctx.fillStyle = rgba(COLOR.vitalsHRV.hex, 0.85);
    ctx.font = `bold ${TYPE.MICRO}px ${FONT.mono}`;
      ctx.textAlign = 'left';
      ctx.fillText(`SD1 (corto plazo): ${Math.round(sd1)}ms`, plotMargin + 4, plotMargin + 10);
      ctx.fillText(`SD2 (largo plazo): ${Math.round(sd2)}ms`, plotMargin + 4, plotMargin + 20);
    }

    // 5. Dibujar los Puntos del Gráfico de Poincaré
    pairs.forEach((p, idx) => {
      const x = toX(p.x);
      const y = toY(p.y);

      // Calcular si el punto es un outlier o latido irregular (diferencia > 20% de la media)
      const isIrregular = Math.abs(p.x - p.y) > meanX * 0.15;

      ctx.beginPath();
      ctx.arc(x, y, isIrregular ? 3.5 : 2.5, 0, Math.PI * 2);
      
      if (isIrregular) {
        ctx.fillStyle = COLOR.danger.hex;
        ctx.strokeStyle = rgba(COLOR.danger.hex, 0.6);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        // Degradado de color según el índice temporal para ver la evolución.
        // Mezcla perceptual en OKLCH entre los dos roles extremos, no un
        // recorrido sRGB calculado a mano.
        const progress = idx / pairs.length;
        ctx.fillStyle = mix(COLOR.success.hex, COLOR.info.hex, progress); // success → info
      }
      ctx.fill();
    });

  }, [hrv, width, height]);

  return (
    <div
      className="relative flex flex-col items-center justify-center p-3 rounded-2xl shadow-2xl overflow-hidden"
      style={{
        background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
        border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
      }}
    >
      <div className="flex items-center gap-1.5 mb-2">
        <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: `color-mix(in oklch, ${COLOR.alarmLow.css} 60%, transparent)` }} />
        <span className="font-bold tracking-wider uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: `color-mix(in oklch, ${COLOR.alarmLow.css} 70%, transparent)` }}>
          Espacio HRV (Gráfico de Poincaré)
        </span>
      </div>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Gráfico de Poincaré de variabilidad cardíaca. SD1: ${Math.round(hrv.sd1)} ms, SD2: ${Math.round(hrv.sd2)} ms. Diagonal indica ritmo constante; dispersión perpendicular indica modulación autonómica.`}
        className="rounded-xl shadow-inner"
        style={{ border: `1px solid color-mix(in oklch, ${COLOR.border.css} 30%, transparent)` }}
      />
      <div className="mt-2 max-w-[220px] text-center leading-relaxed" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
        Diagonal: ritmo sinusal constante. Dispersión perpendicular: modulación autonómica (HRV).
      </div>
    </div>
  );
};
