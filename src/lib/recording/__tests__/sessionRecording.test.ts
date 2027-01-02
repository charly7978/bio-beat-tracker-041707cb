import { describe, it, expect } from 'vitest';
import { RECORDING_COLUMNS, RECORDING_LIMITS, SessionRecorder, decodeRecording } from '../sessionRecording';
import type { ProcessedSignal } from '@/types/signal';

function frame(i: number, over: Partial<ProcessedSignal> = {}, diag: Record<string, unknown> = {}): ProcessedSignal {
  return {
    timestamp: 5000 + i * 40,
    rawValue: i * 0.5, cancellerInput: i * 0.25, filteredValue: i * 0.125,
    quality: 70, fingerDetected: true, contactState: 'STABLE_CONTACT', motionArtifact: false,
    perfusionIndex: 0.01, rawRed: 200, rawGreen: 40, rawBlue: 10,
    motionReferences: [0.5, 0.25, 0.9, 1, 2, 3],
    roi: { x: 0, y: 0, width: 1, height: 1 },
    diagnostics: {
      message: '', hasPulsatility: true, pulsatilityValue: 0, coverageRatio: 0.9,
      sourceRanking: { active: 'GREEN', greenWeight: 0.75 },
      placementEvidence: { pressure: 'IDEAL', pressureScore: 0.5 },
      motionCanceller: { state: 'CANCELLING', gain: 0.5, activity: 1 },
      sqm: { sqi: 80, saturationRatio: 0.25, clipLowRatio: 0.125, fpsEffective: 25 },
      continuity: { epoch: 2, cuts: { segmentBreaks: 3, contactLosses: 0, lastCause: i < 150 ? 'EXPOSURE_STEP' : 'CAUSA_DESCONOCIDA' } },
      ...diag,
    },
    ...over,
  } as unknown as ProcessedSignal;
}

const context = { labels: { heartRate: { value: 72, status: 'VALID' } }, device: {}, camera: {}, appVersion: 't' };

describe('SessionRecorder', () => {
  it('copia el contexto del mismo cuadro y marca como sin dato lo que no llegó', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2027-01-02T00:00:00Z'));
    for (let i = 0; i < 200; i++) {
      rec.record(frame(i), 70, i < 100 ? undefined : {
        publishedStage: 'READY', verifiedState: 'HOLD', verifiedEvidence: 3, usefulMs: 1234.5,
        exposureRevision: 4, exposureSettling: false, exposureLocked: true,
      });
    }
    const { header, bytes } = rec.finish(context);
    const { header: read, columns } = decodeRecording(bytes);
    expect(header.version).toBe(6);
    expect(read.enums.cutCause[columns.cut_cause[10]]).toBe('EXPOSURE_STEP');
    // Una causa que el formato no conoce queda como "sin dato", no como otra causa.
    expect(read.enums.cutCause[columns.cut_cause[160]]).toBe('NONE');
    // Sin contexto: todo queda como "sin dato", nunca un valor supuesto.
    expect(read.enums.publishedStage[columns.published_stage[10]]).toBe('UNKNOWN');
    expect(read.enums.verifiedState[columns.verified_state[10]]).toBe('UNKNOWN');
    expect(read.enums.flag[columns.exposure_settling[10]]).toBe('UNKNOWN');
    expect(read.enums.flag[columns.exposure_locked[10]]).toBe('UNKNOWN');
    // Con contexto: copia exacta.
    expect(read.enums.publishedStage[columns.published_stage[150]]).toBe('READY');
    expect(read.enums.verifiedState[columns.verified_state[150]]).toBe('HOLD');
    expect(columns.verified_evidence[150]).toBe(3);
    expect(columns.useful_ms[150]).toBe(1234.5);
    expect(columns.exposure_revision[150]).toBe(4);
    expect(read.enums.flag[columns.exposure_settling[150]]).toBe('NO');
    expect(read.enums.flag[columns.exposure_locked[150]]).toBe('YES');
  });

  it('guarda cada cuadro con su canal, recorte y presión, y el archivo se lee igual', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2026-12-02T01:00:00Z'));
    for (let i = 0; i < 200; i++) rec.record(frame(i), 72);
    const { header, bytes } = rec.finish(context);
    const { header: read, columns } = decodeRecording(bytes);

    expect(read).toEqual(JSON.parse(JSON.stringify(header)));
    expect(read.columns).toEqual([...RECORDING_COLUMNS]);
    expect(read.rows).toBe(200);
    expect(columns.t_ms[0]).toBe(0);
    expect(columns.t_ms[199]).toBe(199 * 40);
    expect(columns.pulse[8]).toBe(1);
    expect(columns.pulse_before_motion_model[8]).toBe(2);
    expect(read.enums.activeSource[columns.active_source[5]]).toBe('GREEN');
    expect(columns.green_weight[5]).toBe(0.75);
    expect(columns.clip_high[5]).toBe(0.25);
    expect(columns.clip_low[5]).toBe(0.125);
    expect(read.enums.pressureState[columns.pressure_state[5]]).toBe('IDEAL');
    expect(columns.pressure_score[5]).toBe(0.5);
    expect([columns.centroid_x[5], columns.accel_z[5]]).toEqual([0.5, 3]);
    expect(columns.bpm[5]).toBe(72);
    expect(read.labels).toEqual(context.labels);
  });

  it('resume la sesión con lo medido', () => {
    const rec = new SessionRecorder();
    rec.start();
    for (let i = 0; i < 100; i++) rec.record(frame(i), null);
    for (let i = 100; i < 200; i++) {
      rec.record(frame(i, { motionArtifact: true }, {
        sourceRanking: { active: 'RED', greenWeight: 0 },
        placementEvidence: { pressure: 'HEAVY', pressureScore: 0.9 },
        sqm: { saturationRatio: 0.75, clipLowRatio: 0 },
      }), null);
    }
    const s = rec.summarize();
    expect(s.rows).toBe(200);
    expect(s.sampleRateHz).toBeCloseTo(25, 5);
    expect(s.sourceFraction).toEqual({ RED: 0.5, GREEN: 0.5, RG: 0 });
    expect(s.pressureFraction.HEAVY).toBe(0.5);
    expect(s.clipHighMean).toBe(0.5);
    expect(s.clipHighMax).toBe(0.75);
    expect(s.motionArtifactFraction).toBe(0.5);
    expect(s.segmentBreaks).toBe(3);
  });

  it('un valor ausente queda en 0, no se inventa', () => {
    const rec = new SessionRecorder();
    rec.start();
    rec.record({ timestamp: 1, rawValue: Number.NaN, filteredValue: 0, quality: 0, fingerDetected: false,
      roi: { x: 0, y: 0, width: 0, height: 0 } } as unknown as ProcessedSignal, undefined);
    const { columns } = decodeRecording(rec.finish(context).bytes);
    for (const name of RECORDING_COLUMNS) expect(columns[name][0]).toBe(0);
  });

  it('descarta sesiones sin dedo o demasiado cortas', () => {
    const short = new SessionRecorder();
    short.start();
    for (let i = 0; i < RECORDING_LIMITS.minRows - 1; i++) short.record(frame(i), 0);
    expect(short.isWorthKeeping()).toBe(false);

    const noFinger = new SessionRecorder();
    noFinger.start();
    for (let i = 0; i < 400; i++) noFinger.record(frame(i, { fingerDetected: false }), 0);
    expect(noFinger.isWorthKeeping()).toBe(false);

    const good = new SessionRecorder();
    good.start();
    for (let i = 0; i < 400; i++) good.record(frame(i), 0);
    expect(good.isWorthKeeping()).toBe(true);
  });

  it('no graba fuera de una sesión y se detiene al llenarse', () => {
    const rec = new SessionRecorder();
    rec.record(frame(0), 0);
    expect(rec.rowCount).toBe(0);
    rec.start();
    for (let i = 0; i < RECORDING_LIMITS.maxRows + 10; i++) rec.record(frame(i), 0);
    expect(rec.rowCount).toBe(RECORDING_LIMITS.maxRows);
    expect(rec.summarize().truncated).toBe(true);
  });
});

describe('SessionRecorder — formato 6: colocación del dedo medida en el cuadro', () => {
  it('copia el sellado y el campo de cobertura tal cual, y deja en 0 lo que no llegó', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2027-01-02T00:00:00Z'));
    const measured = {
      sealRatio: 0.75,
      previewOptics: {
        quadrantCover: [1, 1, 0.5, 0.5], meanLuma: 80, darkRatio: 0, torchReliable: true, wrongLensDark: false,
        lensTissue: 0.5, lensOpen: 0.25, openX: 0.5, openY: 0.875, openRed: 190, openGreen: 200, openBlue: 205,
      },
    };
    for (let i = 0; i < 200; i++) rec.record(frame(i, {}, i < 100 ? {} : measured), 70);
    const { columns } = decodeRecording(rec.finish(context).bytes);
    expect(columns.lens_open[10]).toBe(0);
    expect(columns.seal[150]).toBe(0.75);
    expect(columns.lens_tissue[150]).toBe(0.5);
    expect(columns.lens_open[150]).toBe(0.25);
    expect(columns.lens_open_x[150]).toBe(0.5);
    expect(columns.lens_open_y[150]).toBe(0.875);
    expect([columns.lens_open_r[150], columns.lens_open_g[150], columns.lens_open_b[150]]).toEqual([190, 200, 205]);
  });
});

describe('SessionRecorder — formato 4: zonas de la imagen y sensores de movimiento', () => {
  it('copia el brillo de cada zona tal cual y deja en 0 lo que no llegó', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2027-01-02T00:00:00Z'));
    const zones = Array.from({ length: 18 }, (_, z) => (z < 9 ? 160 + z : 20 + z));
    for (let i = 0; i < 200; i++) rec.record(frame(i, i < 100 ? {} : { zoneLevels: zones }), 70);
    const { columns } = decodeRecording(rec.finish(context).bytes);
    expect(columns.zone_r0[10]).toBe(0);
    expect(columns.zone_g8[10]).toBe(0);
    for (let z = 0; z < 9; z++) {
      expect(columns[`zone_r${z}`][150]).toBe(160 + z);
      expect(columns[`zone_g${z}`][150]).toBe(29 + z);
    }
  });

  it('guarda los sensores de movimiento a su propio ritmo, con el tiempo referido al primer cuadro', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2027-01-02T00:00:00Z'));
    // Sensores a 100 muestras/s; la cámara a 25 cuadros/s (el primer cuadro llega en t = 5000).
    for (let k = 0; k < 800; k++) rec.recordMotion(4990 + k * 10, 0.5, -0.25, 9.75, 1, 2, null);
    for (let i = 0; i < 200; i++) rec.record(frame(i), 70);
    rec.recordMotion(Number.NaN, 1, 1, 1, 1, 1, 1);
    const { header, bytes } = rec.finish(context);
    const read = decodeRecording(bytes);
    expect(header.imu).toEqual({ rows: 800, columns: ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'], truncated: false });
    expect(read.imu.t_ms[0]).toBe(-10);
    expect(read.imu.t_ms[1]).toBe(0);
    expect(read.imu.t_ms[799]).toBe(7980);
    expect(read.imu.ax[400]).toBe(0.5);
    expect(read.imu.ay[400]).toBe(-0.25);
    expect(read.imu.az[400]).toBe(9.75);
    expect(read.imu.gy[400]).toBe(2);
    // Un eje que el teléfono no informa queda en 0.
    expect(read.imu.gz[400]).toBe(0);
    // Las columnas por cuadro no se mueven de lugar por el bloque nuevo.
    expect(read.columns.t_ms[199]).toBe(199 * 40);
    expect(read.columns.raw_red[199]).toBe(200);
  });

  it('no graba sensores fuera de una medición y avisa cuando se llenó', () => {
    const rec = new SessionRecorder();
    rec.recordMotion(1, 1, 1, 1, 1, 1, 1);
    expect(rec.motionRowCount).toBe(0);
    rec.start();
    for (let k = 0; k < RECORDING_LIMITS.maxImuRows + 5; k++) rec.recordMotion(k, 0, 0, 0, 0, 0, 0);
    for (let i = 0; i < 200; i++) rec.record(frame(i), 70);
    const { header } = rec.finish(context);
    expect(header.imu?.rows).toBe(RECORDING_LIMITS.maxImuRows);
    expect(header.imu?.truncated).toBe(true);
  });
});
