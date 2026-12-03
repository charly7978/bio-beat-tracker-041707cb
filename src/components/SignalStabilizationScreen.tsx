import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import type { ProcessedSignal } from '@/types/signal';
import './SignalStabilizationScreen.css';

interface SignalStabilizationScreenProps {
  subscribe: (listener: (signal: ProcessedSignal) => void) => () => void;
  isMonitoring: boolean;
  onStart: () => void;
  onClose: () => void;
}

type StabilizationReading = NonNullable<NonNullable<ProcessedSignal['diagnostics']>['stabilizationFrame']>;

type AcquisitionStage = NonNullable<ProcessedSignal['diagnostics']>['acquisitionStage'];
type CancellerState = NonNullable<NonNullable<ProcessedSignal['diagnostics']>['motionCanceller']>['state'];

interface SignalFrame {
  number: number;
  elapsedMs: number;
  epoch?: number;
  reading?: StabilizationReading;
  acquisitionStage: AcquisitionStage;
  cancellerState?: CancellerState;
  contact: boolean;
  motion: boolean;
}

const WINDOW_SECONDS = 6;
const WINDOW_MS = WINDOW_SECONDS * 1000;
const MAX_FRAMES = WINDOW_SECONDS * CAPTURE_TIMING_DEFAULTS.maxSampleRateHz + 1;
const ACQUISITION_LABELS = {
  SEARCHING: 'Buscando contacto',
  STABILIZING: 'Estabilizando',
  READY: 'Señal lista',
};
const CANCELLER_LABELS: Record<CancellerState, string> = {
  WARMING: 'Preparando el cancelador',
  IDLE: 'Cancelador en reposo',
  LEARNING: 'Aprendiendo el movimiento',
  CANCELLING: 'Cancelando movimiento',
  FROZEN: 'Cancelación suspendida',
};
const CAMERA_ERRORS: Record<string, string> = {
  permission_denied: 'Permiso de cámara denegado. Podés habilitarlo en los ajustes del dispositivo.',
  not_found: 'No se encontró la cámara trasera.',
  not_readable: 'La cámara está en uso o no se puede abrir.',
  abort: 'Se interrumpió el inicio de la cámara.',
};
const AMPLITUDE_FORMAT = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 3 });
const AXIS_FORMAT = new Intl.NumberFormat('es-AR', { maximumSignificantDigits: 4 });
const TIME_FORMAT = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

function drawTraces(
  ctx: CanvasRenderingContext2D,
  frames: readonly SignalFrame[],
  selected: SignalFrame | undefined,
  width: number,
  height: number,
  limit: number,
) {
  const inset = 10;
  const plotWidth = width - inset * 2;
  const plotHeight = height - inset * 2;
  if (plotWidth <= 0 || plotHeight <= 0) return;

  const newestMs = frames[frames.length - 1]?.elapsedMs ?? 0;
  const xAt = (ms: number) => inset + plotWidth * (1 - (newestMs - ms) / WINDOW_MS);
  const yAt = (value: number) => height / 2 - (value / limit) * plotHeight / 2;

  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = '#22333c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let second = 0; second <= WINDOW_SECONDS; second++) {
    const x = inset + plotWidth * (second / WINDOW_SECONDS);
    ctx.moveTo(x, inset);
    ctx.lineTo(x, height - inset);
  }
  for (let row = 0; row <= 4; row++) {
    const y = inset + plotHeight * (row / 4);
    ctx.moveTo(inset, y);
    ctx.lineTo(width - inset, y);
  }
  ctx.stroke();

  ctx.fillStyle = '#e8b36942';
  for (const frame of frames) {
    if (frame.motion) ctx.fillRect(xAt(frame.elapsedMs) - 1.5, inset, 3, plotHeight);
  }

  ctx.lineJoin = 'round';
  for (const key of ['input', 'output'] as const) {
    const color = key === 'input' ? '#9db4be' : '#7ee0b4';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = key === 'input' ? 1.25 : 1.8;
    ctx.beginPath();
    let previous: SignalFrame | undefined;
    for (const frame of frames) {
      if (!frame.reading) {
        previous = undefined;
        continue;
      }
      const x = xAt(frame.elapsedMs);
      const y = yAt(frame.reading[key]);
      const continuous = previous && previous.epoch === frame.epoch &&
        frame.elapsedMs - previous.elapsedMs <= CAPTURE_TIMING_DEFAULTS.maxFrameGapMs;
      if (continuous) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
        ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
      previous = frame;
    }
    ctx.stroke();
  }

  if (selected) {
    const x = xAt(selected.elapsedMs);
    ctx.strokeStyle = '#e8f2f6a6';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, inset);
    ctx.lineTo(x, height - inset);
    ctx.stroke();
  }
}

export function SignalStabilizationScreen({ subscribe, isMonitoring, onStart, onClose }: SignalStabilizationScreenProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const historyRef = useRef<SignalFrame[]>([]);
  const firstTimestampRef = useRef<number | null>(null);
  const pausedRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [liveFrames, setLiveFrames] = useState<readonly SignalFrame[]>([]);
  const [replay, setReplay] = useState<{ frames: readonly SignalFrame[]; index: number } | null>(null);
  const [plotSize, setPlotSize] = useState({ width: 0, height: 0, dpr: 1 });
  const frames = replay?.frames ?? liveFrames;
  const selected = frames[replay?.index ?? frames.length - 1];
  const peak = frames.reduce((largest, frame) => frame.reading
    ? Math.max(largest, Math.abs(frame.reading.input), Math.abs(frame.reading.output))
    : largest, 0);
  const hasReadings = frames.some(frame => frame.reading);
  const amplitudeLimit = peak > 0 ? peak * 1.08 : 1;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  useEffect(() => {
    const handleCameraError = (event: Event) => {
      const type = (event as CustomEvent<{ type?: string }>).detail?.type;
      setCameraError((type && CAMERA_ERRORS[type]) || 'No se pudo iniciar la cámara trasera.');
    };
    window.addEventListener('camera-error', handleCameraError);
    return () => window.removeEventListener('camera-error', handleCameraError);
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => setPlotSize({
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
    });
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { width, height, dpr } = plotSize;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawTraces(ctx, frames, replay ? selected : undefined, width, height, amplitudeLimit);
  }, [plotSize, frames, replay, selected, amplitudeLimit]);

  useEffect(() => {
    if (!isMonitoring) return;

    let paintRequest: number | null = null;
    const unsubscribe = subscribe(signal => {
      const { timestamp, diagnostics } = signal;
      if (!Number.isFinite(timestamp)) return;
      firstTimestampRef.current ??= timestamp;
      const elapsedMs = timestamp - firstTimestampRef.current;
      const history = historyRef.current;
      const last = history[history.length - 1];
      if (last && elapsedMs <= last.elapsedMs) return;

      const sample = diagnostics?.stabilizationFrame;
      const reading = sample && Number.isFinite(sample.input) && Number.isFinite(sample.output) ? sample : undefined;
      history.push({
        number: (last?.number ?? 0) + 1,
        elapsedMs,
        reading,
        epoch: diagnostics?.continuity?.epoch,
        acquisitionStage: diagnostics?.acquisitionStage,
        cancellerState: diagnostics?.motionCanceller?.state,
        contact: signal.contactState !== 'NO_CONTACT',
        motion: signal.motionArtifact === true,
      });
      while (history.length > MAX_FRAMES || history[0].elapsedMs < elapsedMs - WINDOW_MS) history.shift();

      if (pausedRef.current || paintRequest !== null) return;
      paintRequest = window.requestAnimationFrame(() => {
        paintRequest = null;
        if (!pausedRef.current) setLiveFrames(history.slice());
      });
    });

    return () => {
      unsubscribe();
      if (paintRequest !== null) window.cancelAnimationFrame(paintRequest);
    };
  }, [isMonitoring, subscribe]);

  const toggleReplay = () => {
    if (replay) {
      pausedRef.current = false;
      setLiveFrames(historyRef.current.slice());
      setReplay(null);
      return;
    }
    const snapshot = historyRef.current.slice();
    if (snapshot.length === 0) return;
    pausedRef.current = true;
    setReplay({ frames: snapshot, index: snapshot.length - 1 });
  };

  const moveToFrame = (index: number) => {
    setReplay(current => current && {
      frames: current.frames,
      index: Math.max(0, Math.min(index, current.frames.length - 1)),
    });
  };

  const startCapture = () => {
    historyRef.current = [];
    firstTimestampRef.current = null;
    pausedRef.current = false;
    setCameraError(null);
    setLiveFrames([]);
    setReplay(null);
    onStart();
  };

  const closeScreen = () => {
    dialogRef.current?.close();
    onClose();
  };

  const stageLabel = selected?.acquisitionStage && ACQUISITION_LABELS[selected.acquisitionStage];
  const isLive = isMonitoring && !replay && !cameraError;
  const captureLabel = replay ? 'En pausa' : isLive ? 'En vivo' : 'Sin captura activa';
  const readingLabel = selected?.reading?.accepted ? 'Muestra publicada' : 'Muestra excluida';
  let emptyMessage = 'Iniciá la captura para comparar la señal en vivo.';
  if (cameraError) emptyMessage = cameraError;
  else if (isMonitoring && !selected) emptyMessage = 'Esperando los primeros cuadros de la cámara.';
  else if (isMonitoring && !selected?.contact) emptyMessage = 'Apoyá el dedo sobre la cámara trasera y el flash.';
  else if (isMonitoring) emptyMessage = 'Esperando una muestra óptica.';

  return (
    <dialog
      ref={dialogRef}
      className="stabilization-screen overflow-y-auto"
      aria-labelledby="stabilization-title"
      onCancel={event => {
        event.preventDefault();
        closeScreen();
      }}
    >
      <div className="stabilization-layout">
        <header className="stabilization-header">
          <button type="button" className="stabilization-back" onClick={closeScreen} aria-label="Volver al monitor">
            <ArrowLeft size={19} aria-hidden="true" />
          </button>
          <div>
            <h1 id="stabilization-title">Estabilización de señal</h1>
            <p className="stabilization-status">
              <span data-active={isLive}>{captureLabel}</span>
              {stageLabel && <span>{stageLabel}</span>}
            </p>
          </div>
        </header>

        <section className="stabilization-panel" aria-label="Comparación de la señal PPG">
          <div className="stabilization-panel-header">
            <h2>Señal PPG</h2>
            <div className="stabilization-legend">
              <span className="stabilization-legend-input">Antes del cancelador</span>
              <span className="stabilization-legend-output">Después del cancelador</span>
              <span className="stabilization-legend-motion">Alerta de movimiento</span>
            </div>
          </div>
          <figure className="stabilization-chart">
            <figcaption>Amplitud relativa · Escala compartida</figcaption>
            <div className="stabilization-plot">
              {hasReadings && (
                <div className="stabilization-amplitude" aria-hidden="true">
                  <span>{AXIS_FORMAT.format(amplitudeLimit)}</span>
                  <span>0</span>
                  <span>{AXIS_FORMAT.format(-amplitudeLimit)}</span>
                </div>
              )}
              <div className="stabilization-waveform">
                <canvas
                  ref={canvasRef}
                  width={Math.round(plotSize.width * plotSize.dpr)}
                  height={Math.round(plotSize.height * plotSize.dpr)}
                  role="img"
                  aria-label="Trazos de PPG antes y después del cancelador de movimiento en los últimos seis segundos"
                />
                {!hasReadings && (
                  <div className="stabilization-empty">
                    <p role={cameraError ? 'alert' : undefined}>{emptyMessage}</p>
                    {!isMonitoring && (
                      <button type="button" className="instrument-primary-action" onClick={startCapture}>
                        Iniciar captura
                      </button>
                    )}
                  </div>
                )}
                <div className="stabilization-time-axis" aria-hidden="true">
                  <span>−{WINDOW_SECONDS} s</span>
                  <span>−{WINDOW_SECONDS / 2} s</span>
                  <span>0 s</span>
                </div>
              </div>
            </div>
          </figure>
        </section>

        <section className="stabilization-review" aria-label="Inspección cuadro a cuadro">
          <div className="stabilization-frame-meta">
            <h2>{selected ? `Cuadro ${selected.number}` : 'Cuadro a cuadro'}</h2>
            {selected && (
              <span className="stabilization-time">
                <span className="sr-only">Tiempo desde el primer cuadro </span>
                +{TIME_FORMAT.format(selected.elapsedMs / 1000)} s
              </span>
            )}
          </div>
          <dl className="stabilization-readings">
            <div><dt>Entrada</dt><dd>{selected?.reading ? AMPLITUDE_FORMAT.format(selected.reading.input) : '—'}</dd></div>
            <div><dt>Salida</dt><dd>{selected?.reading ? AMPLITUDE_FORMAT.format(selected.reading.output) : '—'}</dd></div>
            <div data-motion={selected?.motion}>
              <dt>Movimiento</dt><dd>{selected ? selected.motion ? 'Alerta activa' : 'Sin alerta' : '—'}</dd>
            </div>
          </dl>
          {selected && (
            <p className="stabilization-reading-state">
              <span>{selected.reading ? readingLabel : 'Sin muestra para el cancelador'}</span>
              {selected.cancellerState && (
                <span data-cancelling={selected.cancellerState === 'CANCELLING'}>
                  {CANCELLER_LABELS[selected.cancellerState]}
                </span>
              )}
            </p>
          )}
          <div className="stabilization-controls">
            <button type="button" onClick={toggleReplay} disabled={!selected}>
              {replay ? <Play size={17} aria-hidden="true" /> : <Pause size={17} aria-hidden="true" />}
              {replay ? 'Volver en vivo' : 'Pausar vista'}
            </button>
            <button
              type="button"
              onClick={() => replay && moveToFrame(replay.index - 1)}
              aria-label="Cuadro anterior"
              disabled={!replay || replay.index === 0}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => replay && moveToFrame(replay.index + 1)}
              aria-label="Cuadro siguiente"
              disabled={!replay || replay.index === replay.frames.length - 1}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
            <input
              type="range"
              aria-label="Elegir cuadro"
              aria-valuetext={selected ? `Cuadro ${selected.number}` : undefined}
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={Math.max(0, replay?.index ?? frames.length - 1)}
              disabled={!replay || frames.length < 2}
              onChange={event => moveToFrame(event.currentTarget.valueAsNumber)}
            />
          </div>
        </section>
      </div>
    </dialog>
  );
}
