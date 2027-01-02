import { it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import type { ProcessedSignal } from '../../../types/signal';
import { setLogLevel } from '../../../utils/logger';
import * as SP from '../../../config/signalProcessing';
import { VITAL_THRESHOLDS } from '../../../config/vitalThresholds';
const ImageDataCtor: typeof ImageData = globalThis.ImageData ?? class {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
} as unknown as typeof ImageData;
globalThis.ImageData = ImageDataCtor;
const SIDE = 64;
const order = new Float32Array(SIDE * SIDE);
for (let i = 0; i < order.length; i++) order[i] = ((i * 2654435761) >>> 0) / 4294967296;
function frame(levels: number[]): ImageData {
  const data = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let i = 0; i < order.length; i++) {
    for (let c = 0; c < 3; c++) { const base = Math.floor(levels[c]); data[i * 4 + c] = base + (levels[c] - base > order[i] ? 1 : 0); }
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, SIDE, SIDE);
}
it('replay', () => {
  setLogLevel('silent');
  const knobs = JSON.parse(process.env.KNOBS ?? '{}') as Record<string, number>;
  const roots: Record<string, unknown> = { ...SP, VITAL_THRESHOLDS };
  for (const [path, v] of Object.entries(knobs)) {
    const parts = path.split('.'); let o = roots as any;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    if (!(parts.at(-1)! in o)) throw new Error('knob ' + path);
    o[parts.at(-1)!] = v;
  }
  let sessions = JSON.parse(readFileSync('/tmp/study/sessions.json', 'utf8'));
  if (process.env.ONLY) sessions = sessions.filter((s: any) => process.env.ONLY!.split(',').some(p => s.id.startsWith(p)));
  const rows: unknown[] = [];
  for (const s of sessions) {
    let L: ProcessedSignal | null = null;
    const p = new PPGSignalProcessor(x => { L = x; });
    p.start();
    const m = { id: s.id, out: [] as number[], cs: [] as number[], rs: [] as string[], msg: {} as Record<string, number>, cuts: null as unknown };
    let prevT = s.t[0];
    for (let i = 0; i < s.t.length; i++) {
      L = null;
      p.processFrame(frame([s.r[i], s.g[i], s.b[i]]), 5000 + s.t[i]);
      const dt = Math.min(250, s.t[i] - prevT); prevT = s.t[i];
      const l = L as ProcessedSignal | null;
      m.out.push(l && l.filteredValue !== 0 ? 1 : 0);
      m.cs.push(!l ? 0 : l.contactState === 'STABLE_CONTACT' ? 2 : l.fingerDetected ? 1 : 0);
      m.rs.push(l?.diagnostics?.continuity?.reason ?? '-');
      if (l && l.fingerDetected && l.contactState !== 'STABLE_CONTACT') { const k = (l.diagnostics?.message ?? '').slice(0, 48); m.msg[k] = (m.msg[k] ?? 0) + dt; }
      if (l?.diagnostics?.continuity?.cuts) m.cuts = l.diagnostics.continuity.cuts;
    }
    p.stop();
    rows.push(m);
  }
  writeFileSync(process.env.REPLAY_OUT ?? '/tmp/study/replay.json', JSON.stringify(rows));
}, 900_000);
