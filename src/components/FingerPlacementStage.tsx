/**
 * ETAPA DE COLOCACIÓN — la ventana de referencia interactiva del dedo.
 *
 * QUÉ ES. Cuando el usuario arranca una medición y la señal todavía no es
 * estable, la pantalla entera se convierte en una sala oscura con UN foco: la
 * lente. Este componente es todo lo que esa sala necesita además del cristal
 * que pinta el canvas — héroe verbal grande, flechas que obligan a mover el
 * dedo, anillo de progreso real, tacto con respuesta y ningún cartelito
 * suelto— y nada de lo que no necesita.
 *
 * DE DÓNDE SALE CADA PÍXEL DE TEXTO. Del snapshot que publica el bucle de
 * render del canvas (`usePlacementStage`), que a su vez lo resuelve con las
 * MISMAS funciones puras que pintan la lente (`resolvePlacementGuidance`,
 * `resolveGuideTone`, `resolvePlacementArrows`). Este componente NO decide
 * ningún estado: si decidiera el suyo, la retícula podría apuntar a un sitio
 * que la lente no reconoce. No inventa datos: si el pipeline no midió
 * cobertura o centroide, ese indicador no se dibuja.
 *
 * POR QUÉ DOM Y NO MÁS CANVAS. El canvas pinta la escena a 60 fps, pero el
 * texto grande, el glass, el tacto y las animaciones con curva viven en DOM:
 * ahí tienen accesibilidad real (selección, foco, lectores), `backdrop-filter`
 * y políticas de movimiento del sistema. El canvas pone la imagen; aquí se
 * pone la conversación.
 *
 * TACTO. La ventana responde al dedo de la mano que sostiene el móvil: cada
 * pulsación deja una onda en el punto exacto, un haz viaja desde el toque
 * hasta la lente («tu gesto alimenta la lectura») y mantener pulsado completa
 * un anillo que SOLO se cierra cuando el contacto es el correcto. No bloquea
 * ninguna medición: la adquisición la manda la señal, esto es confirmación
 * palpable, no una puerta.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePlacementStage } from '@/store/placementStage';
import type { HapticSignature } from '@/feedback/hapticLanguage';
import { PLACEMENT_ARROW_GHOST, PRESSURE_LABELS } from '@/lib/ui/lensGuide';

interface FingerPlacementStageProps {
  /** Háptica centralizada (hub). El componente nunca vibra por su cuenta. */
  onHaptic?: (signature: HapticSignature) => boolean;
}

/** Duración del gesto «mantener pulsado» para confirmar la lectura. */
const HOLD_MS = 2000;
/** Radio del anillo de confirmación (constante → circunferencia constante). */
const HOLD_R = 30;
const HOLD_C = 2 * Math.PI * HOLD_R;
/** Tiempo que la etapa sigue en pantalla al retirarse (fundido de salida). */
const EXIT_MS = 420;
/** Ondas simultáneas como máximo: el tacto repetido no inunda el DOM. */
const MAX_RIPPLES = 5;

interface Ripple {
  id: number;
  x: number;
  y: number;
}

interface Nudge {
  id: number;
  text: string;
  tone: 'ok' | 'warn';
}

/** `prefers-reduced-motion` real, con el mismo trato que el canvas. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      setReduced(mq.matches);
      const onChange = (e: MediaQueryListEvent): void => setReduced(e.matches);
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
      }
      const legacy = mq as MediaQueryList & { addListener?: (f: () => void) => void };
      legacy.addListener?.(onChange);
      return () => legacy.removeListener?.(onChange);
    } catch {
      setReduced(false);
    }
  }, []);
  return reduced;
}

/** Chevron reutilizable: una flecha es más clara que cualquier palabra. */
function Chevron({ dir }: { dir: 'up' | 'down' | 'left' | 'right' }): React.JSX.Element {
  const rot = { up: -90, right: 0, down: 90, left: 180 }[dir];
  return (
    <svg viewBox="0 0 24 24" className="w-6 h-6" style={{ transform: `rotate(${rot}deg)` }} aria-hidden="true">
      <path
        d="M6 5l8 7-8 7"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function FingerPlacementStage({ onHaptic }: FingerPlacementStageProps): React.JSX.Element | null {
  const snapshot = usePlacementStage((s) => s.snapshot);
  const reducedMotion = useReducedMotion();

  // Montaje diferido: la salida se funde (420 ms) en vez de desaparecer.
  const [mounted, setMounted] = useState(snapshot.active);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (snapshot.active) {
      setMounted(true);
      setLeaving(false);
      return;
    }
    if (!mounted) return;
    setLeaving(true);
    const t = window.setTimeout(() => {
      setMounted(false);
      setLeaving(false);
    }, EXIT_MS);
    return () => window.clearTimeout(t);
  }, [snapshot.active, mounted]);

  const [ripples, setRipples] = useState<Ripple[]>([]);
  const [nudges, setNudges] = useState<Nudge[]>([]);
  /** Punto del gesto activo (null = sin gesto). */
  const [hold, setHold] = useState<{ x: number; y: number; id: number } | null>(null);
  /** Altura real del héroe: posiciona la sala sin taps de medida mágicos. */
  const [heroH, setHeroH] = useState(88);
  const heroWrapRef = useRef<HTMLDivElement>(null);
  const rippleId = useRef(0);
  const holdIdRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);
  // El estado listo se lee en el instante de completar el anillo: no puede
  // venir de un closure obsoleto, porque justo entonces cambia de valor.
  const readyRef = useRef(snapshot.ready);
  readyRef.current = snapshot.ready;

  const pushNudge = useCallback((text: string, tone: 'ok' | 'warn') => {
    const id = ++rippleId.current;
    setNudges((prev) => [...prev.slice(-1), { id, text, tone }]);
    window.setTimeout(() => {
      setNudges((prev) => prev.filter((n) => n.id !== id));
    }, 1400);
  }, []);

  const addRipple = useCallback((x: number, y: number) => {
    const id = ++rippleId.current;
    setRipples((prev) => [...prev.slice(-(MAX_RIPPLES - 1)), { id, x, y }]);
  }, []);

  const dropRipple = useCallback((id: number) => {
    setRipples((prev) => prev.filter((r) => r.id !== id));
  }, []);

  /** Completa el anillo: sólo cuenta si el contacto real ya es el correcto. */
  const onHoldComplete = useCallback(() => {
    if (readyRef.current) {
      pushNudge('LECTURA CONFIRMADA', 'ok');
      onHaptic?.('phaseReady');
    } else {
      pushNudge('AÚN NO · COLOCA LA YEMA', 'warn');
      onHaptic?.('tap');
    }
    setHold(null);
  }, [onHaptic, pushNudge]);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== null) return; // un gesto a la vez
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    pointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    addRipple(x, y);
    onHaptic?.('tap');
    setHold({ x, y, id: ++holdIdRef.current });
  }, [addRipple, onHaptic]);

  const endHold = useCallback(() => {
    pointerIdRef.current = null;
    setHold(null);
  }, []);

  useEffect(() => () => { pointerIdRef.current = null; }, []);

  // Medida real del héroe: la sala se coloca con lo que el texto ocupa de
  // verdad (dos líneas + chips no miden igual en todos los anchos), no con una
  // altura supuesta. Re-medir en cada cambio de instrucción: el texto crece.
  useLayoutEffect(() => {
    const el = heroWrapRef.current;
    if (!el) return;
    const measure = (): void => setHeroH(el.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mounted, snapshot.heading]);

  // Reducción de movimiento: el anillo no se anima (el sistema fuerza
  // `animation-duration: 0.01ms`), así que la confirmación la lleva un reloj
  // real en lugar de un `animationend` que dispararía al instante.
  useEffect(() => {
    if (!hold || !reducedMotion) return;
    const t = window.setTimeout(onHoldComplete, HOLD_MS);
    return () => window.clearTimeout(t);
  }, [hold, reducedMotion, onHoldComplete]);

  if (!mounted) return null;

  const { lens, tone, accent, heading, detail, arrows, progress, coverage, pressure, error, bpm, ready, detected } = snapshot;
  // Latido real: la cadencia la mide el pipeline. Sin pulso aún, respiración
  // lenta para que la ventana nunca parezca congelada.
  const beatDuration = bpm > 0 ? `${(60 / bpm).toFixed(2)}s` : '2.4s';
  const toneIsOk = tone === 'CONTACT';
  // El héroe se cuela en el aire que queda ENTRE la barra superior y la lente,
  // centrado en ese hueco: ni tapa la instrumentación ni flota lejos del dedo.
  // Sin geometría (etapa recién montada) cae a una posición fija sensata.
  const heroTop = lens
    ? Math.max(48, Math.round((lens.cy - lens.radius) / 2 - heroH / 2))
    : 54;
  // La capa táctil arranca bajo el héroe: así el gesto nunca queda oculto
  // detrás de la tarjeta y la onda nace donde el usuario ve que toca.
  const touchTop = heroTop + heroH + 10;

  return (
    <div
      className={`pointer-events-none absolute inset-0 z-10 select-none ${leaving ? 'stage-exit' : 'stage-enter'}`}
      aria-hidden="true"
      data-testid="finger-placement-stage"
    >
      {/* ─── Héroe verbal: una frase, grande, donde mira el usuario ─── */}
      <div
        ref={heroWrapRef}
        className="absolute inset-x-0 flex justify-center px-4"
        style={{ top: heroTop }}
      >
        <div
          key={heading}
          className="stage-hero-in flex max-w-[420px] items-center gap-3 rounded-[22px] border px-3.5 py-2.5 backdrop-blur-xl"
          style={{
            borderColor: `${accent}55`,
            background: 'linear-gradient(180deg, rgba(2,8,20,0.86) 0%, rgba(2,8,20,0.70) 100%)',
            boxShadow: `0 18px 44px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.03) inset, 0 0 22px ${accent}22`,
          }}
        >
          {/* Disco de estado: late con el pulso REAL cuando lo hay. */}
          <div
            className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border ${reducedMotion ? '' : 'stage-beat'}`}
            style={{
              borderColor: `${accent}66`,
              background: `radial-gradient(circle at 50% 35%, ${accent}2e, rgba(0,0,0,0) 70%)`,
              animationDuration: beatDuration,
              color: accent,
            }}
          >
            {ready ? (
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            ) : pressure === 'HEAVY' ? (
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 13V9.5a1.5 1.5 0 013 0V12" />
                <path d="M11 12V8.5a1.5 1.5 0 013 0V12" />
                <path d="M14 12v-1.5a1.5 1.5 0 013 0V15a5 5 0 01-5 5h-1.2a5.5 5.5 0 01-4.3-2.1L4 14.5a1.6 1.6 0 012.2-2.2L8 14" />
              </svg>
            )}
          </div>

          <div className="min-w-0">
            <p
              className="font-heading text-[17px] font-extrabold uppercase leading-tight tracking-[0.01em] text-white"
              style={{ textShadow: `0 0 18px ${accent}55` }}
            >
              {heading || 'Coloca la yema'}
            </p>
            <p className="mt-0.5 font-sans text-[11.5px] font-medium leading-snug text-slate-300/90">
              {detail || 'Cubre la cámara trasera sin apretar'}
            </p>

            {/* Referencia completa: sólo lo que el pipeline midió.
                Una cobertura de 0% o una presión sin dedo no informan nada —
                son la medida de la ausencia — así que se callan. */}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {typeof coverage === 'number' && coverage > 0.02 && (
                <span
                  className="rounded-full border px-2 py-[2px] font-mono text-[9px] font-bold tracking-wider"
                  style={{ borderColor: `${accent}44`, color: accent, background: `${accent}14` }}
                >
                  COBERTURA {Math.round(coverage * 100)}%
                </span>
              )}
              {pressure && detected && (
                <span
                  className="rounded-full border px-2 py-[2px] font-mono text-[9px] font-bold tracking-wider"
                  style={{
                    borderColor: pressure === 'HEAVY' ? '#FF333355' : 'rgba(148,163,184,0.25)',
                    color: pressure === 'HEAVY' ? '#ff6b6b' : 'rgba(226,232,240,0.75)',
                    background: 'rgba(148,163,184,0.08)',
                  }}
                >
                  {PRESSURE_LABELS[pressure]}
                </span>
              )}
              {progress > 0.01 && (
                <span className="rounded-full border border-white/10 bg-white/5 px-2 py-[2px] font-mono text-[9px] font-bold tracking-wider text-slate-300">
                  {Math.round(progress * 100)}%
                </span>
              )}
              {/* Error persistente: dentro del héroe, no en un cartel flotante. */}
              {error && (
                <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-[2px] font-mono text-[9px] font-bold tracking-wider text-amber-200">
                  {error}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ─── Aros vivos alrededor del cristal (fuera del foco oscuro) ─── */}
      {lens && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          {/* Anillo discontinuo girando: la ventana está activa, no es marco.
              Los radios usan la MISMA compresión de corona que calcula la sala
              para el cristal (lens.crown): donde no hay sitio, los anillos se
              pegan al aro en lugar de salirse de la pantalla. */}
          {!reducedMotion && (
            <circle
              cx={lens.cx}
              cy={lens.cy}
              r={lens.radius * (1 + 0.30 * (lens.crown ?? 1))}
              fill="none"
              stroke={accent}
              strokeWidth={1}
              strokeDasharray="3 12"
              opacity={0.32}
              className="stage-spin"
              style={{ transformOrigin: `${lens.cx}px ${lens.cy}px` }}
            />
          )}
          {/* Anillo de latido REAL: late al ritmo medido por el pipeline. */}
          <circle
            cx={lens.cx}
            cy={lens.cy}
            r={lens.radius * (1 + 0.20 * (lens.crown ?? 1))}
            fill="none"
            stroke={toneIsOk ? accent : 'rgba(255,255,255,0.16)'}
            strokeWidth={toneIsOk ? 2 : 1}
            opacity={toneIsOk ? 0.5 : 0.35}
            className={reducedMotion ? undefined : 'stage-beat-ring'}
            style={{ transformOrigin: `${lens.cx}px ${lens.cy}px`, animationDuration: beatDuration }}
          />
        </svg>
      )}

      {/* ─── Flechas: obligan a mover el dedo en la dirección medida ─── */}
      {lens && arrows && (
        <div className="pointer-events-none absolute inset-0">
          {(
            [
              ['right', arrows.right, lens.cx - lens.radius * 0.74, lens.cy],
              ['left', arrows.left, lens.cx + lens.radius * 0.74, lens.cy],
              ['down', arrows.down, lens.cx, lens.cy - lens.radius * 0.74],
              ['up', arrows.up, lens.cx, lens.cy + lens.radius * 0.74],
            ] as Array<['up' | 'down' | 'left' | 'right', number, number, number]>
          ).map(([dir, strength, x, y]) => {
            const active = strength > PLACEMENT_ARROW_GHOST;
            const scale = 0.82 + 0.18 * strength;
            // La animación pisa el `transform` inline (las animaciones ganan al
            // estilo en línea), así que la escala viaja en variables: la base
            // cuando la flecha es fantasma y la pulsada cuando exige mover.
            const base = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
            const pulse = `translate(-50%, -50%) scale(${(scale * 1.14).toFixed(3)})`;
            return (
              <div
                key={dir}
                className={`absolute flex h-[46px] w-[46px] items-center justify-center rounded-full border backdrop-blur-md ${active && !reducedMotion ? 'stage-nudge' : ''}`}
                style={{
                  left: x,
                  top: y,
                  color: accent,
                  borderColor: active ? `${accent}aa` : 'rgba(255,255,255,0.10)',
                  background: active ? `${accent}26` : 'rgba(2,8,20,0.35)',
                  opacity: 0.12 + 0.88 * strength,
                  transform: base,
                  ['--stage-arrow-transform' as string]: base,
                  ['--stage-arrow-transform-pulse' as string]: pulse,
                  boxShadow: active ? `0 0 20px ${accent}55` : 'none',
                } as React.CSSProperties}
              >
                <Chevron dir={dir} />
              </div>
            );
          })}
        </div>
      )}

      {/* ─── Capa táctil: ondas, haz y anillo de confirmación ─── */}
      <div
        className="absolute inset-x-0 bottom-[136px] touch-none"
        style={{ top: touchTop, pointerEvents: 'auto' }}
        onPointerDown={onPointerDown}
        onPointerUp={endHold}
        onPointerCancel={endHold}
        onLostPointerCapture={endHold}
      >
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          {ripples.map((r) => (
            <circle
              key={r.id}
              cx={r.x}
              cy={r.y}
              r={18}
              fill="none"
              stroke="#ffffff"
              strokeWidth={1.5}
              className={reducedMotion ? undefined : 'stage-ripple'}
              style={{ transformOrigin: `${r.x}px ${r.y}px` }}
              onAnimationEnd={() => dropRipple(r.id)}
            />
          ))}
        </svg>

        {/* Ondas del toque (DOM, para que se atenúen solas). */}
        {ripples.map((r) => (
          <span
            key={`dot-${r.id}`}
            className={`absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white ${reducedMotion ? 'opacity-40' : 'stage-tap-dot'}`}
            style={{ left: r.x, top: r.y }}
          />
        ))}

        {/* Haz del toque a la lente: el gesto viaja hasta la lectura. */}
        {hold && lens && !reducedMotion && (
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <line
              x1={hold.x}
              y1={hold.y}
              x2={lens.cx}
              y2={lens.cy}
              stroke={accent}
              strokeWidth={1.4}
              strokeDasharray="5 9"
              opacity={0.75}
              className="stage-beam"
            />
          </svg>
        )}

        {/* Anillo de «mantener pulsado»: sólo se cierra con contacto correcto. */}
        {hold && (
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ left: hold.x, width: 0, height: 0 }}
            aria-hidden="true"
          >
            <circle
              cx={hold.x}
              cy={hold.y}
              r={HOLD_R}
              fill="none"
              stroke="rgba(255,255,255,0.14)"
              strokeWidth={3}
            />
            <circle
              key={hold.id}
              cx={hold.x}
              cy={hold.y}
              r={HOLD_R}
              fill="none"
              stroke={accent}
              strokeWidth={3}
              strokeLinecap="round"
              strokeDasharray={HOLD_C}
              className="stage-hold"
              style={{
                transform: `rotate(-90deg)`,
                transformOrigin: `${hold.x}px ${hold.y}px`,
                animationDuration: `${HOLD_MS}ms`,
                ['--stage-hold-c' as string]: String(HOLD_C),
                filter: `drop-shadow(0 0 6px ${accent}88)`,
              } as React.CSSProperties}
              onAnimationEnd={reducedMotion ? undefined : onHoldComplete}
            />
          </svg>
        )}

        {/* Ola de lectura: mientras el contacto es correcto, la lente late. */}
        {hold && lens && ready && !reducedMotion && (
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <circle
              cx={lens.cx}
              cy={lens.cy}
              r={lens.radius}
              fill="none"
              stroke={accent}
              strokeWidth={2}
              className="stage-wave"
              style={{ transformOrigin: `${lens.cx}px ${lens.cy}px` }}
            />
          </svg>
        )}
      </div>

      {/* ─── Confirmación / aviso del gesto ─── */}
      {nudges.map((n) => (
        <div
          key={n.id}
          className={`stage-flash pointer-events-none absolute inset-x-0 flex justify-center ${reducedMotion ? 'relative' : ''}`}
          style={{ top: '50%' }}
        >
          <span
            className={`rounded-full border px-4 py-1.5 font-mono text-[11px] font-bold tracking-[0.14em] backdrop-blur-md ${
              n.tone === 'ok' ? 'text-emerald-200' : 'text-amber-200'
            }`}
            style={{
              borderColor: n.tone === 'ok' ? 'rgba(16,185,129,0.55)' : 'rgba(253,224,71,0.5)',
              background: 'rgba(2,8,20,0.78)',
              boxShadow: n.tone === 'ok' ? '0 0 26px rgba(16,185,129,0.35)' : '0 0 26px rgba(253,224,71,0.28)',
            }}
          >
            {n.text}
          </span>
        </div>
      ))}

      {/* Pista de gesto la primera vez: qué hacer con la mano libre. */}
      {detected && !ready && !hold && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[142px] flex justify-center">
          <span className="rounded-full border border-white/10 bg-black/55 px-3 py-1 font-mono text-[9px] font-bold tracking-[0.16em] text-slate-400 backdrop-blur-md">
            MANTÉN PULSADO PARA CONFIRMAR LA LECTURA
          </span>
        </div>
      )}
    </div>
  );
}

export default FingerPlacementStage;
