import { Play, Square, RotateCcw, Box, Cpu, Shield, Activity, Brain, Vibrate, Volume2, VolumeX, Sparkles } from 'lucide-react';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { useFeedbackSettings } from '@/store/feedbackSettings';
import type { HapticSignature } from '@/feedback/hapticLanguage';

export interface ActionButtonsProps {
  isMonitoring: boolean;
  onStartMeasurement: () => void;
  onReset: () => void;
  webgpuAvail?: 'yes' | 'no' | 'checking';
  encryptionReady?: boolean;
  healthAvail?: 'yes' | 'no' | 'checking';
  riskResult?: string | null;
  /** Segundos transcurridos de sesión (para anillo de progreso + cuenta atrás). */
  elapsedTime?: number;
  /** Duración objetivo de sesión (90s auto-corte en useMeasurementSession). */
  totalTime?: number;
  /**
   * Emite una firma háptica. Lo inyecta `PPGSignalMeter` para que este
   * componente no cree su propio hub: dos hubs significan dos historiales de
   * deduplicación, y la deduplicación entre componentes desaparecería.
   */
  onHaptic?: (signature: HapticSignature) => boolean;
  /**
   * Desbloquea el audio. DEBE llamarse dentro de un gesto del usuario: WebAudio
   * no produce sonido sin él, y este es el único momento en que el navegador
   * autoriza el `AudioContext`.
   */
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

  /**
   * POR QUÉ LA FIRMA SALE EN `pointerdown` Y NO EN `click`.
   *
   * `click` se emite al SOLTAR. Durante una medición el dedo del usuario está
   * en la cámara trasera, así que la confirmación tactil llegaría justo cuando
   * la mano ya se aleja — perceptiblemente tarde. `pointerdown` marca el
   * instante de la intención, que es lo que el usuario quiere confirmar.
   *
   * Además cubre pulsaciones con teclado o lector de pantalla que disparan
   * `click` sin `pointerdown`: por eso `click` conserva su acción y NO vuelve
   * a pedir háptica. El hub deduplicaría el par en 120 ms, pero no conviene
   * depender de esa ventana para no vibrar dos veces.
   */
  /**
   * Emite la firma de un control al PRESIONARLO, no al soltarlo.
   *
   * `pointerdown` marca el instante de la intención. Durante una medición el
   * dedo del usuario está en la cámara trasera, así que una confirmación al
   * `click` (que se emite al soltar) llegaría justo cuando la mano ya se aleja.
   *
   * Además cubre teclado y lector de pantalla, que disparan `click` sin
   * `pointerdown`: por eso `onClick` conserva la acción y NO vuelve a pedir
   * háptica. El hub deduplicaría el par en 120 ms, pero no conviene depender de
   * esa ventana para no sentir dos veces.
   */
  const press = (signature: HapticSignature) => () => onHaptic?.(signature);
  // Héroe único de progreso durante REC: el anillo + mm:ss viven SOLO en el
  // botón primario. Reloj complementario al header (restante aquí vs
  // transcurrido SESIÓN allí: el anillo cuenta lo que falta, obj. N9).
  const safeElapsed = Number.isFinite(elapsedTime) ? elapsedTime : 0;
  const safeTotal = Number.isFinite(totalTime) && (totalTime as number) > 0
    ? (totalTime as number) : SESSION_TARGET_S;
  const progress = isMonitoring
    ? Math.max(0, Math.min(1, safeElapsed / safeTotal))
    : 0;
  const ringR = 15;
  const ringC = 2 * Math.PI * ringR;

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-20 flex flex-col items-center justify-end px-3 pt-2 bg-gradient-to-t from-black via-black/95 to-transparent pointer-events-none"
      style={{
        paddingBottom: 'calc(10px + env(safe-area-inset-bottom, 0px))',
      }}
    >
      {/* 1. Fila de Badges de Estado del Sistema — compacta para liberar
          altura al pulgar (una mano ocupada con el dedo en la trasera).
          Solo pre/post sesión: durante REC se ocultan (también AI, que solo
          existe como veredicto post-sesión). */}
      {!isMonitoring && (
      <div className="flex items-center gap-1.5 justify-center mb-1.5 pointer-events-auto">
        <span
          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[8px] font-mono font-bold tracking-wider uppercase border transition-all duration-300 ${
            webgpuAvail === 'yes'
              ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40 glow-cyan shadow-[0_0_12px_rgba(6,182,212,0.35)]'
              : 'bg-zinc-900/70 text-zinc-500 border-zinc-800/80 backdrop-blur-md'
          }`}
        >
          <Cpu className="w-2.5 h-2.5" />
          GPU{webgpuAvail === 'yes' ? '·ON' : ''}
        </span>

        <span
          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[8px] font-mono font-bold tracking-wider uppercase border transition-all duration-300 ${
            encryptionReady
              ? 'bg-amber-500/15 text-amber-300 border-amber-500/40 glow-amber shadow-[0_0_12px_rgba(245,158,11,0.35)]'
              : 'bg-zinc-900/70 text-zinc-500 border-zinc-800/80 backdrop-blur-md'
          }`}
        >
          <Shield className="w-2.5 h-2.5" />
          {encryptionReady ? 'AES-256' : 'ENC—'}
        </span>

        <span
          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[8px] font-mono font-bold tracking-wider uppercase border transition-all duration-300 ${
            healthAvail === 'yes'
              ? 'bg-blue-500/15 text-blue-300 border-blue-500/40 shadow-[0_0_12px_rgba(59,130,246,0.35)]'
              : 'bg-zinc-900/70 text-zinc-500 border-zinc-800/80 backdrop-blur-md'
          }`}
        >
          <Activity className="w-2.5 h-2.5" />
          HEALTH{healthAvail === 'yes' ? '·SYNC' : ''}
        </span>

        {riskResult && (
          <span
            title="Nivel de seguimiento del pulso medido (bienestar experimental, no diagnóstico)"
            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[8px] font-mono font-bold tracking-wider uppercase border transition-all duration-300 ${
              riskResult === 'IMMEDIATE'
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/50 glow-rose animate-pulse'
                : riskResult === 'SOON'
                ? 'bg-orange-500/20 text-orange-300 border-orange-500/50'
                : riskResult === 'MONITOR'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 glow-emerald'
            }`}
          >
            <Brain className="w-2.5 h-2.5" />
            AI·{riskResult}
          </span>
        )}
      </div>
      )}

      {/* Durante REC no hay tira adicional: el botón primario ya muestra
          anillo + mm:ss (héroe único, obj. R9/N3). Sin píldora Vibra. */}

      {/* 2. Barra de Control Principal Glassmorphic (glass-panel ya trae blur
          16px; sin backdrop-blur-xl extra que lo pisaba con 24px, obj. R1-deck). */}
      <div className="flex items-center gap-2 max-w-sm w-full p-2 rounded-2xl glass-panel border border-white/20 shadow-2xl shadow-black/95 pointer-events-auto">
        {/* Botón Principal: Iniciar / Detener — héroe del pulgar (60px, 1 toque).
            Jerarquía por momento: en reposo invita a iniciar; midiendo muestra
            estado REC pulsante + orden de detener. */}
        <button
          onPointerDown={() => {
            // El desbloqueo de audio va PRIMERO y en el mismo gesto: es lo que
            // autoriza al navegador a reproducir. Si se hiciera después (en
            // `onClick`), el gesto ya habría caducado y no sonaría nada.
            onUnlockAudio?.();
            press(isMonitoring ? 'commit' : 'tap')();
          }}
          onClick={onStartMeasurement}
          aria-label={isMonitoring ? `Detener medición en curso, quedan ${formatRemaining(elapsedTime, totalTime)}` : 'Iniciar medición de pulso'}
          className={`thumb-primary relative flex-1 flex items-center justify-center gap-2 py-4 px-4 rounded-xl font-bold text-xs tracking-wider uppercase font-mono transition-all duration-300 active:scale-[0.96] shadow-xl overflow-hidden ${
            isMonitoring
              ? 'bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 text-white shadow-rose-950/70 glow-rose border border-rose-400/60 hover:brightness-110'
              : 'bg-gradient-to-r from-emerald-500 via-emerald-600 to-teal-600 text-white shadow-emerald-950/70 glow-emerald border border-emerald-400/60 hover:brightness-110 animate-phase-breathe'
          }`}
        >
          {isMonitoring ? (
            <>
              {/* Anillo de progreso de sesión (SVG, sin librerías): el único
                  progreso que manda durante REC. Sin número dentro del anillo:
                  el % vive una sola vez en la línea mm:ss · %. */}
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
                <span className="text-glow-rose flex items-center gap-1.5">
                  <Square className="w-3.5 h-3.5 fill-current text-rose-100" aria-hidden="true" />
                  ● REC · Detener
                </span>
                <span className="text-[10px] font-bold tracking-widest text-rose-100/90 mt-1">
                  {formatRemaining(elapsedTime, totalTime)} · {Math.round(progress * 100)}%
                </span>
              </span>
            </>
          ) : (
            <>
              <Play className="w-5 h-5 fill-current text-emerald-100" />
              <span className="text-glow-emerald">Iniciar medición</span>
            </>
          )}
        </button>

        {/* Conmutador 3D / 2D Integrado — objetivo de pulgar 52px */}
        <button
          type="button"
          onClick={toggle3D}
          aria-pressed={is3DEnabled}
          title={is3DEnabled ? 'Modo 3D activo · pulsar para 2D' : 'Modo 2D activo · pulsar para 3D'}
          className={`thumb-secondary flex items-center justify-center gap-1.5 py-4 px-3.5 rounded-xl font-bold text-[10px] font-mono tracking-wider uppercase transition-colors duration-300 active:scale-[0.95] border ${
            is3DEnabled
              ? 'border-cyan-400/70 bg-cyan-950/70 text-cyan-200 shadow-lg shadow-cyan-950/50'
              : 'border-white/15 bg-white/5 text-zinc-300 hover:text-white hover:border-white/30 hover:bg-white/10'
          }`}
        >
          <Box className={`w-4 h-4 transition-transform duration-300 ${is3DEnabled ? 'rotate-12 text-cyan-300' : 'text-zinc-400'}`} />
          <span>{is3DEnabled ? '3D' : '2D'}</span>
        </button>

        {/* Botón Reset — deshabilitado durante REC para evitar borrado
            accidental con el pulgar que sostiene el móvil (una mano ocupada). */}
        <button
          type="button"
          onPointerDown={press('tap')}
          onClick={onReset}
          disabled={isMonitoring}
          aria-label={isMonitoring ? 'Reiniciar deshabilitado durante la medición' : 'Reiniciar medición'}
          title={isMonitoring ? 'Detén la medición para reiniciar' : 'Reiniciar buffer y estadísticas'}
          className={`thumb-secondary flex items-center justify-center gap-1 py-4 px-3 rounded-xl font-bold text-[10px] font-mono tracking-wider uppercase border transition-all duration-300 ${
            isMonitoring
              ? 'text-zinc-600 bg-white/[0.02] border-white/5 opacity-50 cursor-not-allowed'
              : 'text-zinc-300 bg-white/5 hover:bg-white/10 hover:text-white active:bg-white/15 active:scale-[0.95] border-white/15 hover:border-white/30'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5 text-zinc-400 group-hover:text-white" />
          <span>Reset</span>
        </button>
      </div>

      {/* 3. Preferencias de retroalimentación.
          Táctil y audio van SEPARADOS a propósito: son sentidos distintos con
          rutinas de saturación distintas, y apagar el táctil no debería callar
          una confirmación sonora que el usuario sigue necesitando.

          Solo en reposo. Durante REC la única mano del usuario está en la
          cámara trasera: dos conmutadores más abajo son dos objetivos que el
          pulgar busca por error y pulsaría sin querer. Fuera de REC no estorban
          y son el único sitio donde se cambian.

          `aria-pressed` + `aria-label` con el ESTADO dentro del nombre: un
          lector de pantalla debe oír "vibración, botón sin pulsar" y no solo
          "vibración". Un conmutador cuyo estado solo se ve con color es
          invisible para quien no percibe el color. */}
      {!isMonitoring && (
        <div
          className="flex items-center gap-2 mt-2 pointer-events-auto"
          role="group"
          aria-label="Preferencias de retroalimentación"
        >
          <button
            type="button"
            onClick={toggleHaptics}
            aria-pressed={hapticsEnabled}
            aria-label={`Vibración al medir ${hapticsEnabled ? 'activada' : 'desactivada'}`}
            title={
              hapticsEnabled
                ? 'Vibración activada · un pulso por latido medido'
                : 'Vibración desactivada'
            }
            className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold tracking-wider uppercase border transition-colors duration-300 active:scale-[0.95] ${
              hapticsEnabled
                ? 'border-cyan-400/60 bg-cyan-950/60 text-cyan-200'
                : 'border-white/10 bg-white/[0.03] text-zinc-500'
            }`}
          >
            <Vibrate
              className={`w-3.5 h-3.5 ${hapticsEnabled ? 'text-cyan-300' : 'text-zinc-600'}`}
              aria-hidden="true"
            />
            <span>Táctil</span>
            <span className="sr-only">{hapticsEnabled ? 'activada' : 'desactivada'}</span>
          </button>

          <button
            type="button"
            onClick={toggleAudio}
            aria-pressed={audioEnabled}
            aria-label={`Sonido de aviso ${audioEnabled ? 'activado' : 'desactivado'}`}
            title={
              audioEnabled
                ? 'Sonido activado · un tono por latido medido'
                : 'Sonido desactivado'
            }
            className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold tracking-wider uppercase border transition-colors duration-300 active:scale-[0.95] ${
              audioEnabled
                ? 'border-amber-400/60 bg-amber-950/60 text-amber-200'
                : 'border-white/10 bg-white/[0.03] text-zinc-500'
            }`}
          >
            {audioEnabled ? (
              <Volume2 className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-zinc-600" aria-hidden="true" />
            )}
            <span>Audio</span>
            <span className="sr-only">{audioEnabled ? 'activado' : 'desactivado'}</span>
          </button>

          <button
            type="button"
            onClick={togglePhosphor}
            aria-pressed={phosphorEnabled}
            aria-label={`Estela de la onda ${phosphorEnabled ? 'activada' : 'desactivada'}`}
            title={
              phosphorEnabled
                ? 'Estela activada · la onda brilla sutil'
                : 'Estela desactivada · trazo nítido'
            }
            className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg font-mono text-[11px] font-bold tracking-wider uppercase border transition-colors duration-300 active:scale-[0.95] ${
              phosphorEnabled
                ? 'border-emerald-400/60 bg-emerald-950/60 text-emerald-200'
                : 'border-white/10 bg-white/[0.03] text-zinc-500'
            }`}
          >
            <Sparkles
              className={`w-3.5 h-3.5 ${phosphorEnabled ? 'text-emerald-300' : 'text-zinc-600'}`}
              aria-hidden="true"
            />
            <span>Estela</span>
            <span className="sr-only">{phosphorEnabled ? 'activada' : 'desactivada'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
