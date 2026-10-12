import { Play, Square, RotateCcw, Box, Cpu, Shield, Activity, Brain, Vibrate, Volume2, VolumeX, Sparkles } from 'lucide-react';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { useFeedbackSettings } from '@/store/feedbackSettings';
import type { HapticSignature } from '@/feedback/hapticLanguage';
import { COLOR, RADIUS, SPACE, TYPE, TOUCH, SHADOW } from '@/design/tokens';

export interface ActionButtonsProps {
  isMonitoring: boolean;
  onStartMeasurement: () => void;
  onReset: () => void;
  webgpuAvail?: 'yes' | 'no' | 'checking';
  encryptionReady?: boolean;
  healthAvail?: 'yes' | 'no' | 'checking';
  riskResult?: string | null;
  elapsedTime?: number;
  totalTime?: number;
  onHaptic?: (signature: HapticSignature) => boolean;
  onUnlockAudio?: () => void;
}

const SESSION_TARGET_S = 90;

function formatRemaining(elapsed: number, total: number): string {
  const e = Number.isFinite(elapsed) ? elapsed : 0;
  const t = Number.isFinite(total) && total > 0 ? total : SESSION_TARGET_S;
  const remaining = Math.max(0, t - Math.floor(e));
  const mm = Math.floor(remaining / 60);
  const ss = remaining % 60;
  return `${mm}:${ss.toString().padStart(2, '0')}`;
}

const badgeBase = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: SPACE.xs,
  padding: `${SPACE.xs}px ${SPACE.sm}px`,
  borderRadius: RADIUS.pill,
  fontSize: TYPE.MICRO,
  fontFamily: 'var(--font-mono)',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  border: '1px solid',
} as const;

export function ActionButtons({
  isMonitoring,
  onStartMeasurement,
  onReset,
  webgpuAvail = 'no',
  encryptionReady = false,
  healthAvail = 'no',
  riskResult = null,
  elapsedTime = 0,
  totalTime = SESSION_TARGET_S,
  onHaptic,
  onUnlockAudio,
}: ActionButtonsProps) {
  const is3DEnabled = usePpg3dSettings((s) => s.enabled);
  const toggle3D = usePpg3dSettings((s) => s.toggle);
  const hapticsEnabled = useFeedbackSettings((s) => s.hapticsEnabled);
  const audioEnabled = useFeedbackSettings((s) => s.audioEnabled);
  const phosphorEnabled = useFeedbackSettings((s) => s.phosphorEnabled);
  const toggleHaptics = useFeedbackSettings((s) => s.toggleHaptics);
  const toggleAudio = useFeedbackSettings((s) => s.toggleAudio);
  const togglePhosphor = useFeedbackSettings((s) => s.togglePhosphor);

  const press = (signature: HapticSignature) => () => onHaptic?.(signature);

  const safeElapsed = Number.isFinite(elapsedTime) ? elapsedTime : 0;
  const safeTotal = Number.isFinite(totalTime) && (totalTime as number) > 0 ? (totalTime as number) : SESSION_TARGET_S;
  const progress = isMonitoring ? Math.max(0, Math.min(1, safeElapsed / safeTotal)) : 0;
  const ringR = 15;
  const ringC = 2 * Math.PI * ringR;

  const toggleBase = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.xs,
    minHeight: TOUCH.MIN,
    minWidth: TOUCH.MIN,
    borderRadius: RADIUS.md,
    fontSize: TYPE.MICRO,
    fontFamily: 'var(--font-mono)',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    cursor: 'pointer',
    transition: 'all 180ms cubic-bezier(0.2, 0, 0, 1)',
  } as const;

  const gpuStyle = webgpuAvail === 'yes'
    ? { background: `color-mix(in oklch, ${COLOR.info.css} 15%, transparent)`, color: COLOR.info.css, borderColor: `color-mix(in oklch, ${COLOR.info.css} 40%, transparent)`, boxShadow: SHADOW.sm }
    : { background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, color: COLOR.textDim.css, borderColor: `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)` };

  const encStyle = encryptionReady
    ? { background: `color-mix(in oklch, ${COLOR.warning.css} 15%, transparent)`, color: COLOR.warning.css, borderColor: `color-mix(in oklch, ${COLOR.warning.css} 40%, transparent)`, boxShadow: SHADOW.sm }
    : { background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, color: COLOR.textDim.css, borderColor: `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)` };

  const healthStyle = healthAvail === 'yes'
    ? { background: `color-mix(in oklch, ${COLOR.alarmLow.css} 15%, transparent)`, color: COLOR.alarmLow.css, borderColor: `color-mix(in oklch, ${COLOR.alarmLow.css} 40%, transparent)`, boxShadow: SHADOW.sm }
    : { background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, color: COLOR.textDim.css, borderColor: `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)` };

  const riskStyle = riskResult === 'IMMEDIATE'
    ? { background: `color-mix(in oklch, ${COLOR.alarmHigh.css} 20%, transparent)`, color: COLOR.alarmHigh.css, borderColor: `color-mix(in oklch, ${COLOR.alarmHigh.css} 50%, transparent)`, animation: 'pulse 2s infinite' }
    : riskResult === 'SOON'
    ? { background: `color-mix(in oklch, ${COLOR.warning.css} 20%, transparent)`, color: COLOR.warning.css, borderColor: `color-mix(in oklch, ${COLOR.warning.css} 50%, transparent)` }
    : riskResult === 'MONITOR'
    ? { background: `color-mix(in oklch, ${COLOR.alarmMedium.css} 20%, transparent)`, color: COLOR.alarmMedium.css, borderColor: `color-mix(in oklch, ${COLOR.alarmMedium.css} 50%, transparent)` }
    : { background: `color-mix(in oklch, ${COLOR.success.css} 20%, transparent)`, color: COLOR.success.css, borderColor: `color-mix(in oklch, ${COLOR.success.css} 50%, transparent)` };

  const primaryBg = isMonitoring
    ? `linear-gradient(135deg, ${COLOR.alarmHigh.css} 0%, color-mix(in oklch, ${COLOR.alarmHigh.css} 80%, ${COLOR.alarmMedium.css}) 100%)`
    : `linear-gradient(135deg, ${COLOR.success.css} 0%, color-mix(in oklch, ${COLOR.success.css} 80%, ${COLOR.alarmLow.css}) 100%)`;

  const primaryBorder = isMonitoring
    ? `color-mix(in oklch, ${COLOR.alarmHigh.css} 60%, transparent)`
    : `color-mix(in oklch, ${COLOR.success.css} 60%, transparent)`;

  const toggle3DColor = is3DEnabled ? COLOR.alarmLow.css : COLOR.textSecondary.css;
  const toggle3DBg = is3DEnabled ? `color-mix(in oklch, ${COLOR.alarmLow.css} 15%, transparent)` : `color-mix(in oklch, ${COLOR.surfaceRaised.css} 40%, transparent)`;
  const toggle3DBorder = is3DEnabled ? `color-mix(in oklch, ${COLOR.alarmLow.css} 40%, transparent)` : `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`;

  const resetColor = isMonitoring ? COLOR.textDim.css : COLOR.textSecondary.css;
  const resetBg = isMonitoring ? `color-mix(in oklch, ${COLOR.bg.css} 30%, transparent)` : `color-mix(in oklch, ${COLOR.surfaceRaised.css} 30%, transparent)`;
  const resetBorder = isMonitoring ? `color-mix(in oklch, ${COLOR.border.css} 10%, transparent)` : `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`;

  const feedbackItems = [
    { key: 'haptics', label: 'Táctil', icon: <Vibrate className="w-3.5 h-3.5" />, enabled: hapticsEnabled, toggle: toggleHaptics, activeColor: COLOR.alarmLow.css },
    { key: 'audio', label: 'Audio', icon: audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />, enabled: audioEnabled, toggle: toggleAudio, activeColor: COLOR.warning.css },
    { key: 'phosphor', label: 'Estela', icon: <Sparkles className="w-3.5 h-3.5" />, enabled: phosphorEnabled, toggle: togglePhosphor, activeColor: COLOR.signalTrace.css },
  ].map((item) => ({
    ...item,
    bg: item.enabled ? `color-mix(in oklch, ${item.activeColor} 15%, transparent)` : `color-mix(in oklch, ${COLOR.surface.css} 30%, transparent)`,
    border: item.enabled ? `color-mix(in oklch, ${item.activeColor} 40%, transparent)` : `color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
  }));

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-20 flex flex-col items-center justify-end pointer-events-none"
      style={{
        padding: `${SPACE.md}px ${SPACE.md}px ${SPACE.md}px`,
        paddingBottom: `calc(${SPACE.md}px + env(safe-area-inset-bottom, 0px))`,
        background: `linear-gradient(to top, ${COLOR.bg.css} 0%, color-mix(in oklch, ${COLOR.bg.css} 95%, transparent) 60%, transparent 100%)`,
      }}
    >
      {!isMonitoring && (
        <div className="flex items-center gap-1.5 justify-center mb-1.5 pointer-events-auto">
          <span style={{ ...badgeBase, ...gpuStyle }}>
            <Cpu className="w-2.5 h-2.5" />
            GPU{webgpuAvail === 'yes' ? '·ON' : ''}
          </span>

          <span style={{ ...badgeBase, ...encStyle }}>
            <Shield className="w-2.5 h-2.5" />
            {encryptionReady ? 'AES-256' : 'ENC—'}
          </span>

          <span style={{ ...badgeBase, ...healthStyle }}>
            <Activity className="w-2.5 h-2.5" />
            HEALTH{healthAvail === 'yes' ? '·SYNC' : ''}
          </span>

          {riskResult && (
            <span
              title="Nivel de seguimiento del pulso medido (bienestar experimental, no diagnóstico)"
              style={{ ...badgeBase, ...riskStyle }}
            >
              <Brain className="w-2.5 h-2.5" />
              AI·{riskResult}
            </span>
          )}
        </div>
      )}

      <div
        className="flex items-center gap-2 max-w-sm w-full p-2 rounded-2xl pointer-events-auto"
        style={{
          background: `color-mix(in oklch, ${COLOR.surface.css} 78%, transparent)`,
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
          boxShadow: SHADOW.xl,
        }}
      >
        <button
          onPointerDown={() => {
            onUnlockAudio?.();
            press(isMonitoring ? 'commit' : 'tap')();
          }}
          onClick={onStartMeasurement}
          aria-label={isMonitoring ? `Detener medición en curso, quedan ${formatRemaining(elapsedTime, totalTime)}` : 'Iniciar medición de pulso'}
          className="relative flex-1 flex items-center justify-center gap-2 py-4 px-4 rounded-xl font-bold uppercase overflow-hidden active:scale-[0.96]"
          style={{
            minHeight: TOUCH.THUMB_PRIMARY_H,
            fontSize: TYPE.BODY,
            fontFamily: 'var(--font-mono)',
            letterSpacing: '0.08em',
            color: COLOR.textPrimary.css,
            background: primaryBg,
            border: `1px solid ${primaryBorder}`,
            boxShadow: SHADOW.lg,
            animation: !isMonitoring ? 'phase-breathe 2.4s ease-in-out infinite' : undefined,
            cursor: 'pointer',
            transition: 'all 180ms cubic-bezier(0.2, 0, 0, 1)',
          }}
        >
          {isMonitoring ? (
            <>
              <svg width="36" height="36" viewBox="0 0 36 36" className="shrink-0 -ml-1" aria-hidden="true">
                <circle cx="18" cy="18" r={ringR} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="3" />
                <circle
                  cx="18" cy="18" r={ringR} fill="none" stroke="#ffffff" strokeWidth="3"
                  strokeLinecap="round" strokeDasharray={ringC}
                  strokeDashoffset={ringC * (1 - progress)}
                  transform="rotate(-90 18 18)"
                />
              </svg>
              <span className="flex flex-col items-start leading-none">
                <span className="flex items-center gap-1.5" style={{ textShadow: `0 0 12px color-mix(in oklch, ${COLOR.alarmHigh.css} 70%, transparent)` }}>
                  <Square className="w-3.5 h-3.5 fill-current" style={{ color: 'rgba(255,255,255,0.9)' }} aria-hidden="true" />
                  ● REC · Detener
                </span>
                <span style={{ fontSize: TYPE.MICRO, fontWeight: 700, letterSpacing: '0.08em', color: 'rgba(255,255,255,0.9)', marginTop: SPACE.xs }}>
                  {formatRemaining(elapsedTime, totalTime)} · {Math.round(progress * 100)}%
                </span>
              </span>
            </>
          ) : (
            <>
              <Play className="w-5 h-5 fill-current" style={{ color: 'rgba(255,255,255,0.9)' }} />
              <span style={{ textShadow: `0 0 12px color-mix(in oklch, ${COLOR.success.css} 70%, transparent)` }}>Iniciar medición</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={toggle3D}
          aria-pressed={is3DEnabled}
          title={is3DEnabled ? 'Modo 3D activo · pulsar para 2D' : 'Modo 2D activo · pulsar para 3D'}
          className="flex items-center justify-center gap-1.5 py-4 px-3.5 rounded-xl font-bold uppercase transition-colors active:scale-[0.95]"
          style={{
            ...toggleBase,
            minHeight: TOUCH.COMFORTABLE,
            color: toggle3DColor,
            background: toggle3DBg,
            border: `1px solid ${toggle3DBorder}`,
            boxShadow: is3DEnabled ? SHADOW.md : undefined,
          }}
        >
          <Box className={`w-4 h-4 transition-transform ${is3DEnabled ? 'rotate-12' : ''}`} style={{ color: is3DEnabled ? COLOR.alarmLow.css : COLOR.textDim.css }} />
          <span>{is3DEnabled ? '3D' : '2D'}</span>
        </button>

        <button
          type="button"
          onPointerDown={press('tap')}
          onClick={onReset}
          disabled={isMonitoring}
          aria-label={isMonitoring ? 'Reiniciar deshabilitado durante la medición' : 'Reiniciar medición'}
          title={isMonitoring ? 'Detén la medición para reiniciar' : 'Reiniciar buffer y estadísticas'}
          className="flex items-center justify-center gap-1 py-4 px-3 rounded-xl font-bold uppercase transition-all"
          style={{
            ...toggleBase,
            minHeight: TOUCH.COMFORTABLE,
            color: resetColor,
            background: resetBg,
            border: `1px solid ${resetBorder}`,
            opacity: isMonitoring ? 0.5 : 1,
            cursor: isMonitoring ? 'not-allowed' : 'pointer',
          }}
        >
          <RotateCcw className="w-3.5 h-3.5" style={{ color: COLOR.textDim.css }} />
          <span>Reset</span>
        </button>
      </div>

      {!isMonitoring && (
        <div
          className="flex items-center gap-2 mt-2 pointer-events-auto"
          role="group"
          aria-label="Preferencias de retroalimentación"
        >
          {feedbackItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.toggle}
              aria-pressed={item.enabled}
              aria-label={`${item.label} ${item.enabled ? 'activada' : 'desactivada'}`}
              title={item.enabled ? `${item.label} activada` : `${item.label} desactivada`}
              className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg font-bold uppercase transition-colors active:scale-[0.95]"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                letterSpacing: '0.06em',
                color: item.enabled ? item.activeColor : COLOR.textDim.css,
                background: item.bg,
                border: `1px solid ${item.border}`,
                minHeight: TOUCH.MIN,
              }}
            >
              <span aria-hidden="true" style={{ color: item.enabled ? item.activeColor : COLOR.textDim.css }}>{item.icon}</span>
              <span>{item.label}</span>
              <span className="sr-only">{item.enabled ? 'activada' : 'desactivada'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
