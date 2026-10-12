import { Box } from 'lucide-react';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { COLOR, TYPE } from '@/design/tokens';

/**
 * CONTROL DE PROFUNDIDAD 3D — mando de usuario para la `intensity` del
 * monitor (antes sin UI: `setIntensity` existía pero nadie la llamaba).
 *
 * La intensidad escala el yaw del muro sobre la grilla y la altura máxima de
 * las crestas (0.6–1.4, 1 = calibración). Es PRESENTACIÓN pura: no toca
 * detectores, ensemble, SQI ni calibración. Persistida por el store.
 *
 * Accesibilidad: slider nativo con etiqueta + valor textual (no solo visual),
 * piso tipográfico MICRO (11 px), sin color como único canal (el % acompaña).
 */
export function MonitorDepthControl(): React.ReactElement {
  const enabled = usePpg3dSettings((s) => s.enabled);
  const intensity = usePpg3dSettings((s) => s.intensity);
  const setEnabled = usePpg3dSettings((s) => s.setEnabled);
  const setIntensity = usePpg3dSettings((s) => s.setIntensity);

  const percent = Math.round(intensity * 100);

  return (
    <div className="space-y-3">
      <div
        className="flex items-center gap-1.5 uppercase"
        style={{
          fontSize: TYPE.MICRO,
          fontFamily: 'var(--font-mono)',
          fontWeight: 700,
          letterSpacing: '0.08em',
          color: COLOR.textDim.css,
        }}
      >
        <Box className="w-3.5 h-3.5" style={{ color: COLOR.signalTrace.css }} />
        <span>Monitor 3D</span>
      </div>

      <div
        className="rounded-xl p-3.5 space-y-3"
        style={{
          background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`,
          border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="uppercase"
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              fontWeight: 700,
              color: COLOR.textDim.css,
              letterSpacing: '0.06em',
            }}
          >
            Perspectiva 3D
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={enabled ? 'Desactivar perspectiva 3D' : 'Activar perspectiva 3D'}
            onClick={() => setEnabled(!enabled)}
            className="py-2 px-4 rounded-lg font-bold min-h-[44px]"
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-mono)',
              color: enabled ? COLOR.signalTrace.css : COLOR.textDim.css,
              background: enabled
                ? `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)`
                : 'transparent',
              border: `1px solid ${
                enabled
                  ? `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)`
                  : `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`
              }`,
            }}
          >
            {enabled ? '3D · ON' : '2D'}
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="ppg3d-intensity"
              className="uppercase"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: COLOR.textDim.css,
                letterSpacing: '0.06em',
              }}
            >
              Profundidad
            </label>
            <span
              aria-live="polite"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: enabled ? COLOR.textPrimary.css : COLOR.textDim.css,
              }}
            >
              {percent}%
            </span>
          </div>
          <input
            id="ppg3d-intensity"
            type="range"
            min={0.6}
            max={1.4}
            step={0.05}
            value={intensity}
            disabled={!enabled}
            onChange={(e) => setIntensity(Number(e.target.value))}
            aria-label="Profundidad de la perspectiva 3D, de 60 a 140 por ciento"
            className="w-full"
            style={{ accentColor: COLOR.signalTrace.css }}
          />
          <p
            style={{
              fontSize: TYPE.MICRO,
              fontFamily: 'var(--font-sans)',
              color: COLOR.textDim.css,
              lineHeight: 1.4,
            }}
          >
            Controla cuánto se hunde la onda en la grilla. Solo cambia la vista, nunca la medición.
          </p>
        </div>
      </div>
    </div>
  );
}

export default MonitorDepthControl;
