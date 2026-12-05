import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXPORT_SCHEMA = 'bio-beat-acquisition@1';
const LABEL_SCHEMA = 'bio-beat-acquisition-labels@1';
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const MAX_INSPECTIONS = 1;
const MEMBERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const BOOLEAN_OBSERVATION_FIELDS = ['maskedByCamera', 'moving', 'verified'];

const USAGE = `BioMind Lab · reproducción de adquisición sin intervenir en la app

Uso:
  node scripts/biomind-lab.mjs EXPORT.json [OTRO_EXPORT.json] [--labels LABELS.json]
  node scripts/biomind-lab.mjs EXPORT.json --endpoint http://127.0.0.1:8080/v1 --model ID [--max-model-decisions 24]

--request-timeout-ms limita cada llamada del laboratorio (15000 por defecto, máximo 60000).

Los rótulos opcionales usan ${LABEL_SCHEMA} y contienen labels con
attemptId, timestamp y acceptableRegions (0–3, o null para esperar).
Los identificadores locales se asignan en orden, p. ej. export-1-attempt-1.
La salida es un informe JSON. El endpoint local sólo recibe perfiles ópticos.
El control sin acción y el modelo en sombra se evalúan sobre evidencia grabada.
La comparación no estima efectos físicos causales ni exactitud clínica.`;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBetween(value, low, high) {
  return Number.isFinite(value) && value >= low && value <= high;
}

function isRegion(value) {
  return Number.isInteger(value) && value >= 0 && value < MEMBERS.length;
}

function isPoint(value) {
  return isRecord(value) && isBetween(value.x, 0, 1) && isBetween(value.y, 0, 1);
}

function checkQuadrant(quadrant, path) {
  requireValue(isRecord(quadrant), `${path} debe ser una región óptica.`);
  for (const field of ['sampledPixels', 'tissuePixels']) {
    requireValue(Number.isSafeInteger(quadrant[field]) && quadrant[field] >= 0, `${path}.${field} inválido.`);
  }
  requireValue(quadrant.tissuePixels <= quadrant.sampledPixels, `${path} tiene más tejido que píxeles muestreados.`);
  for (const field of ['tissueRatio', 'clippedRatio', 'underexposedRatio']) {
    requireValue(isBetween(quadrant[field], 0, 1), `${path}.${field} debe estar entre 0 y 1.`);
  }
  for (const field of ['meanRed', 'meanGreen']) {
    requireValue(isBetween(quadrant[field], 0, 255), `${path}.${field} debe estar entre 0 y 255.`);
  }
  requireValue(quadrant.centroid === null || isPoint(quadrant.centroid), `${path}.centroid inválido.`);
}

function checkSnapshot(snapshot, path) {
  requireValue(isRecord(snapshot), `${path} debe ser una observación.`);
  requireValue(isBetween(snapshot.timestamp, 0, Number.MAX_SAFE_INTEGER), `${path}.timestamp inválido.`);
  requireValue(Number.isSafeInteger(snapshot.regime) && snapshot.regime >= 0, `${path}.regime inválido.`);
  requireValue(isPoint(snapshot.anchor), `${path}.anchor inválido.`);
  for (const field of BOOLEAN_OBSERVATION_FIELDS) {
    requireValue(typeof snapshot[field] === 'boolean', `${path}.${field} debe ser booleano.`);
  }
  if (snapshot.interruptedAt !== undefined) {
    requireValue(isBetween(snapshot.interruptedAt, 0, snapshot.timestamp), `${path}.interruptedAt inválido.`);
  }
  if (snapshot.verifiedRegion !== undefined) {
    requireValue(snapshot.verified && isRegion(snapshot.verifiedRegion), `${path}.verifiedRegion inválido.`);
  }
  const quadrants = snapshot.optics?.quadrants;
  requireValue(Array.isArray(quadrants) && quadrants.length === MEMBERS.length, `${path} debe contener cuatro regiones.`);
  quadrants.forEach((quadrant, index) => checkQuadrant(quadrant, `${path}.optics.quadrants[${index}]`));
}

function checkEvent(event, path) {
  requireValue(isRecord(event) && ['proposal', 'applied', 'verified'].includes(event.type), `${path}.type inválido.`);
  requireValue(isBetween(event.timestamp, 0, Number.MAX_SAFE_INTEGER), `${path}.timestamp inválido.`);
  if (event.type !== 'verified') {
    const probe = event.probe;
    requireValue(isRecord(probe) && Number.isSafeInteger(probe.regime) && probe.regime >= 0 &&
      isBetween(probe.timestamp, 0, event.timestamp) &&
      isRegion(probe.region) && isPoint(probe.centroid), `${path}.probe inválido.`);
  }
  if (event.region !== undefined) requireValue(isRegion(event.region), `${path}.region inválido.`);
}

function fromTrace(trace, id, path) {
  requireValue(isRecord(trace) && trace.format === EXPORT_SCHEMA, `${path}.format inválido.`);
  requireValue(trace.variant === 'baseline' || trace.variant === 'biomind', `${path}.variant inválido.`);
  requireValue(Array.isArray(trace.events) && isRecord(trace.frames), `${path} debe contener events y el resumen frames.`);
  requireValue(Number.isFinite(trace.durationMs) && trace.durationMs >= 0, `${path}.durationMs inválido.`);
  requireValue(trace.referenceAvailable === false, `${path}.referenceAvailable debe ser false en esta versión.`);
  requireValue(['completed', 'stopped', 'camera_error', 'timeout', 'interrupted'].includes(trace.endReason),
    `${path}.endReason inválido.`);
  for (const field of ['acked', 'timed', 'gapsOver100Ms']) {
    requireValue(Number.isSafeInteger(trace.frames[field]) && trace.frames[field] >= 0, `${path}.frames.${field} inválido.`);
  }
  requireValue(trace.frames.timed <= trace.frames.acked, `${path}.frames.timed no puede superar el total de ack.`);
  if (trace.cameraReadyMs !== undefined) {
    requireValue(isBetween(trace.cameraReadyMs, 0, trace.durationMs), `${path}.cameraReadyMs inválido.`);
  }
  if (trace.firstSignal !== undefined) {
    requireValue(isBetween(trace.firstSignal?.atMs, 0, trace.durationMs), `${path}.firstSignal.atMs inválido.`);
  }
  requireValue(Number.isSafeInteger(trace.droppedEvents) && trace.droppedEvents >= 0, `${path}.droppedEvents inválido.`);
  const frames = [];
  const events = [];
  const outcomes = { verified: 0, not_recovered: 0, inconclusive: 0 };
  const rollbacks = { restored: 0, skipped: 0 };
  for (const [index, event] of trace.events.entries()) {
    const eventPath = `${path}.events[${index}]`;
    requireValue(isRecord(event) && isBetween(event.atMs, 0, trace.durationMs), `${eventPath}.atMs inválido.`);
    if (event.type === 'observation') {
      requireValue(isRecord(event.snapshot), `${eventPath}.snapshot inválido.`);
      frames.push(event.snapshot);
    } else if (event.type === 'proposal' || event.type === 'application' || event.type === 'outcome') {
      requireValue(isRecord(event.probe), `${eventPath}.probe inválido.`);
      if (event.type === 'application') {
        requireValue(typeof event.applied === 'boolean', `${eventPath}.applied debe ser booleano.`);
        if (!event.applied) continue;
      } else if (event.type === 'outcome') {
        requireValue(Object.hasOwn(outcomes, event.outcome), `${eventPath}.outcome inválido.`);
        outcomes[event.outcome]++;
        if (event.rollback !== undefined) {
          requireValue(event.outcome === 'not_recovered' && Object.hasOwn(rollbacks, event.rollback),
            `${eventPath}.rollback inválido.`);
          rollbacks[event.rollback]++;
        }
        continue;
      }
      events.push({ type: event.type === 'proposal' ? 'proposal' : 'applied',
        timestamp: event.probe.timestamp, probe: event.probe });
    } else {
      throw new Error(`${eventPath}.type inválido.`);
    }
  }
  return {
    id: trace.attemptId ?? trace.id ?? id,
    variant: trace.variant,
    frames,
    events,
    capture: {
      durationMs: trace.durationMs,
      endReason: trace.endReason,
      cameraReadyMs: trace.cameraReadyMs ?? null,
      firstSignalMs: trace.firstSignal?.atMs ?? null,
      frameCounters: trace.frames,
      droppedEvents: trace.droppedEvents,
      probeOutcomes: outcomes,
      probeRollbacks: rollbacks,
    },
  };
}

function normalizeExport(value, fileIndex) {
  if (value?.format !== EXPORT_SCHEMA) return value;
  const traces = Array.isArray(value.attempts) ? value.attempts : [value];
  return { schema: EXPORT_SCHEMA,
    attempts: traces.map((trace, index) => fromTrace(trace, `export-${fileIndex}-attempt-${index + 1}`, `attempts[${index}]`)) };
}

export function validateExport(value) {
  requireValue(isRecord(value) && value.schema === EXPORT_SCHEMA && Array.isArray(value.attempts),
    `Se esperaba una exportación ${EXPORT_SCHEMA} con attempts.`);
  const ids = new Set();
  for (const [index, attempt] of value.attempts.entries()) {
    const path = `attempts[${index}]`;
    requireValue(isRecord(attempt) && typeof attempt.id === 'string' && attempt.id.length > 0,
      `${path}.id es obligatorio.`);
    requireValue(!ids.has(attempt.id), `${path}.id repetido.`);
    ids.add(attempt.id);
    requireValue(Array.isArray(attempt.frames) && Array.isArray(attempt.events), `${path} debe contener frames y events.`);
    let previousTimestamp = -1;
    for (const [frameIndex, frame] of attempt.frames.entries()) {
      const framePath = `${path}.frames[${frameIndex}]`;
      checkSnapshot(frame, framePath);
      requireValue(frame.timestamp > previousTimestamp, `${framePath}.timestamp debe ser creciente dentro del intento.`);
      previousTimestamp = frame.timestamp;
    }
    for (const [eventIndex, event] of attempt.events.entries()) checkEvent(event, `${path}.events[${eventIndex}]`);
  }
  return value;
}

function labelKey(attemptId, timestamp) {
  return JSON.stringify([attemptId, timestamp]);
}

function validateLabels(value, attempts) {
  if (value === undefined) return new Map();
  requireValue(isRecord(value) && value.schema === LABEL_SCHEMA && Array.isArray(value.labels),
    `Se esperaba un archivo ${LABEL_SCHEMA} con labels.`);
  const observed = new Set(attempts.flatMap(attempt =>
    attempt.frames.map(frame => labelKey(attempt.id, frame.timestamp))));
  const labels = new Map();
  for (const [index, label] of value.labels.entries()) {
    requireValue(isRecord(label) && typeof label.attemptId === 'string' &&
      Array.isArray(label.acceptableRegions) && label.acceptableRegions.length > 0 &&
      label.acceptableRegions.every(region => region === null || isRegion(region)), `labels[${index}] inválido.`);
    const key = labelKey(label.attemptId, label.timestamp);
    requireValue(observed.has(key) && !labels.has(key), `labels[${index}] no identifica una observación única.`);
    labels.set(key, label.acceptableRegions);
  }
  return labels;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo leer ${file}: ${error.message}`, { cause: error });
  }
}

function matchingProbe(probe, observed) {
  return probe && probe.regime === observed.regime && probe.timestamp === observed.timestamp &&
    probe.region === observed.region &&
    Math.hypot(probe.centroid.x - observed.centroid.x, probe.centroid.y - observed.centroid.y) <= 1e-6;
}

async function loadReasoner() {
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../', import.meta.url)),
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    return await server.ssrLoadModule('/src/lib/finger/acquisitionReasoner.ts');
  } finally {
    await server.close();
  }
}

function simulateCompact(attempt, reasonerModule) {
  const reasoner = new reasonerModule.AcquisitionReasoner();
  const applied = new Map(attempt.events.filter(event => event.type === 'applied')
    .map(event => [event.probe.timestamp, event.probe]));
  // The live policy uses zero as a sentinel. Relocate the replay clock to
  // preserve zero-based recorded times for labels and reporting.
  const offset = 1;
  let matchingApplied = 0;
  let acquisitionClosed = false;
  let recent = [];
  const rows = attempt.frames.map(frame => {
    recent = recent.filter(observation => observation.regime === frame.regime && frame.timestamp - observation.timestamp <= 450);
    const probe = acquisitionClosed ? undefined : reasoner.observe({ ...frame,
      timestamp: frame.timestamp + offset,
      interruptedAt: frame.interruptedAt === undefined ? undefined : frame.interruptedAt + offset,
    });
    const confirmed = applied.get(frame.timestamp);
    if (confirmed && matchingProbe(probe, { ...confirmed, timestamp: confirmed.timestamp + offset })) {
      reasoner.confirm(probe);
      matchingApplied++;
    }
    acquisitionClosed ||= frame.verified;
    const row = { attemptId: attempt.id, frame: acquisitionClosed ? { ...frame, verified: true } : frame,
      recent, compact: probe?.region ?? null };
    recent = [...recent.slice(-2), frame];
    return row;
  });
  return { rows, matchingApplied };
}

function opticalVerdict(frame, region, { acquisitionQuadrant, hasAcquisitionSupport }) {
  if (region === null) return 'WAIT';
  if (frame.maskedByCamera || frame.moving || frame.verified) return 'BLOCKED_STATE';
  if (frame.interruptedAt !== undefined && frame.timestamp - frame.interruptedAt < 180) return 'RECENT_INTERRUPTION';
  const candidate = frame.optics.quadrants[region];
  if (!hasAcquisitionSupport(candidate)) return 'INSUFFICIENT_OPTICS';
  if (acquisitionQuadrant(frame.anchor) === region ||
    Math.max(Math.abs(candidate.centroid.x - frame.anchor.x), Math.abs(candidate.centroid.y - frame.anchor.y)) < 0.09) {
    return 'CURRENT_REGION';
  }
  return 'SUPPORTED_PROPOSAL';
}

function describeAttempt(attempt, matchingApplied) {
  const verified = attempt.frames.find(frame => frame.verified);
  const proposed = attempt.events.filter(event => event.type === 'proposal').length;
  const applied = attempt.events.filter(event => event.type === 'applied').length;
  const first = attempt.frames.at(0)?.timestamp;
  const last = attempt.frames.at(-1)?.timestamp;
  return {
    attemptId: attempt.id,
    variant: attempt.variant ?? null,
    observations: attempt.frames.length,
    observedSpanMs: first === undefined ? null : last - first,
    firstVerifiedAtMs: verified?.timestamp ?? null,
    timeToVerifiedFromFirstObservationMs: verified ? verified.timestamp - first : null,
    acquisitionRegimesObserved: new Set(attempt.frames.map(frame => frame.regime)).size,
    maskedObservations: attempt.frames.filter(frame => frame.maskedByCamera).length,
    movingObservations: attempt.frames.filter(frame => frame.moving).length,
    recordedProposals: proposed,
    recordedApplied: applied,
    replayMatchedApplied: matchingApplied,
    capture: attempt.capture ?? null,
  };
}

function scorePolicy(rows, labels, reasonerModule, pickAction) {
  let proposals = 0;
  let supportedProposals = 0;
  let labeledObservations = 0;
  let labelAgreements = 0;
  let abstentionAgreements = 0;
  let waitOnlyLabels = 0;
  let errors = 0;
  const unsupportedReasons = {};
  for (const row of rows) {
    const region = pickAction(row);
    if (region === undefined) errors++;
    else if (region !== null) {
      proposals++;
      const verdict = opticalVerdict(row.frame, region, reasonerModule);
      if (verdict === 'SUPPORTED_PROPOSAL') supportedProposals++;
      else unsupportedReasons[verdict] = (unsupportedReasons[verdict] ?? 0) + 1;
    }
    const label = labels.get(labelKey(row.attemptId, row.frame.timestamp));
    if (!label) continue;
    labeledObservations++;
    if (label.includes(region)) labelAgreements++;
    if (label.every(action => action === null)) {
      waitOnlyLabels++;
      if (region === null) abstentionAgreements++;
    }
  }
  return { observations: rows.length, proposals, supportedProposals, unsupportedReasons, errors,
    manualLabels: labeledObservations ? { observations: labeledObservations, agreements: labelAgreements,
      waitOnlyCases: waitOnlyLabels, correctAbstentions: abstentionAgreements } : null };
}

function localChatEndpoint(input) {
  let endpoint;
  try { endpoint = new URL(input); } catch { throw new Error('--endpoint debe ser una URL HTTP de loopback.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'];
  requireValue(['http:', 'https:'].includes(endpoint.protocol) && loopback.includes(endpoint.hostname) &&
    !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash,
  '--endpoint admite sólo un servicio local de loopback sin credenciales en la URL.');
  const path = endpoint.pathname.replace(/\/+$/, '');
  endpoint.pathname = path === '' ? '/v1/chat/completions'
    : path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
  return endpoint;
}

function actionTool(name, description, requiresRegion = true) {
  return { type: 'function', function: {
    name, description,
    parameters: { type: 'object', additionalProperties: false,
      properties: requiresRegion ? { region: { type: 'integer', enum: [0, 1, 2, 3] } } : {},
      required: requiresRegion ? ['region'] : [] },
  } };
}

const INSPECT = actionTool('inspect_region', 'Read exact measured optics.');
const PROPOSE = actionTool('propose_region', 'Recommend a different region in shadow.');
const WAIT = actionTool('wait', 'Keep the current region.', false);
const MODEL_SYSTEM = `Read-only optical acquisition. Call exactly one tool.
Wait for a camera mask, motion, verified pulse, recent interruption, or weak optical support.
Quadrants TL,TR,BL,BR contain [tissue%,red clipping%,dark%]. Propose another well-exposed tissue region.
Inspect a region once if exact evidence is needed. No clinical output.`;

function modelEvidence({ frame, recent }) {
  return {
    maskedByCamera: frame.maskedByCamera,
    moving: frame.moving,
    alreadyVerified: frame.verified,
    anchor: { x: frame.anchor.x, y: frame.anchor.y },
    interruptionAgeMs: frame.interruptedAt === undefined ? null : frame.timestamp - frame.interruptedAt,
    quadrants: frame.optics.quadrants.map(quadrant =>
      [quadrant.tissueRatio, quadrant.clippedRatio, quadrant.underexposedRatio].map(value => Math.round(value * 100))),
    recent: recent.map(observation => ({ ageMs: frame.timestamp - observation.timestamp,
      blocked: observation.moving || observation.maskedByCamera,
      tissuePercentages: observation.optics.quadrants.map(quadrant => Math.round(quadrant.tissueRatio * 100)) })),
  };
}

function inspectEvidence(quadrant) {
  return {
    sampledPixels: quadrant.sampledPixels, tissuePixels: quadrant.tissuePixels,
    tissueRatio: quadrant.tissueRatio, meanRed: quadrant.meanRed, meanGreen: quadrant.meanGreen,
    clippedRatio: quadrant.clippedRatio, underexposedRatio: quadrant.underexposedRatio,
    centroid: quadrant.centroid ? { x: quadrant.centroid.x, y: quadrant.centroid.y } : null,
  };
}

async function requestTool(options, messages, tools, apiKey) {
  const response = await fetch(options.endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(options.requestTimeoutMs),
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({ model: options.model, messages, tools, tool_choice: 'auto', temperature: 0, max_tokens: 64 }),
  });
  if (!response.ok) throw new Error(`El endpoint local respondió HTTP ${response.status}.`);
  const body = await response.json();
  const calls = body.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls) || calls.length !== 1) return null;
  const call = calls[0];
  const args = call.function?.arguments;
  if (call.type !== 'function' || typeof args !== 'string' || args.length > 250) return null;
  let parameters;
  try { parameters = JSON.parse(args); } catch { return null; }
  if (!isRecord(parameters)) return null;
  const name = call.function.name;
  const allowed = tools.some(tool => tool.function.name === name);
  if (!allowed) return null;
  if (name === 'wait' && Object.keys(parameters).length === 0) return { action: 'wait' };
  if (Object.keys(parameters).length !== 1 || !isRegion(parameters.region)) return null;
  if (name === 'propose_region') return { action: 'propose', region: parameters.region };
  if (name !== 'inspect_region' || typeof call.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(call.id)) return null;
  return { action: 'inspect', region: parameters.region, callId: call.id };
}

async function shadowDecision(row, options, apiKey) {
  const startedAt = performance.now();
  const messages = [
    { role: 'system', content: MODEL_SYSTEM },
    { role: 'user', content: JSON.stringify(modelEvidence(row)) },
  ];
  let inspections = 0;
  let decision = await requestTool(options, messages, [INSPECT, PROPOSE, WAIT], apiKey);
  if (decision?.action === 'inspect' && inspections < MAX_INSPECTIONS) {
    inspections++;
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: decision.callId, type: 'function',
      function: { name: INSPECT.function.name, arguments: JSON.stringify({ region: decision.region }) } }] });
    messages.push({ role: 'tool', tool_call_id: decision.callId,
      content: JSON.stringify(inspectEvidence(row.frame.optics.quadrants[decision.region])) });
    decision = await requestTool(options, messages, [PROPOSE, WAIT], apiKey);
  }
  const region = decision?.action === 'propose' ? decision.region : decision?.action === 'wait' ? null : undefined;
  return { region, inspections, elapsedMs: performance.now() - startedAt };
}

function sampleCases(rows, limit) {
  if (rows.length <= limit) return rows;
  if (limit === 1) return [rows[Math.floor(rows.length / 2)]];
  return Array.from({ length: limit }, (_, index) => rows[Math.round(index * (rows.length - 1) / (limit - 1))]);
}

function percentile(values, fraction) {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[Math.ceil(fraction * values.length) - 1];
}

async function runShadow(rows, labels, reasonerModule, options) {
  const labeled = rows.filter(row => labels.has(labelKey(row.attemptId, row.frame.timestamp)));
  const cases = sampleCases(labeled.length ? labeled : rows, options.maxModelDecisions);
  const results = [];
  let endpointFailure = null;
  for (const row of cases) {
    try {
      const decision = await shadowDecision(row, options, process.env.BIOMIND_LAB_API_KEY);
      results.push({ ...row, decision });
    } catch (error) {
      endpointFailure = error.message;
      break;
    }
  }
  const latencies = results.map(row => row.decision.elapsedMs);
  return {
    model: options.model,
    requestTimeoutMs: options.requestTimeoutMs,
    sampling: labeled.length ? 'uniform_across_manually_labeled_observations' : 'uniform_across_recorded_observations',
    selectedObservations: cases.length,
    scoredObservations: results.length,
    endpointFailure,
    inspections: results.reduce((total, row) => total + row.decision.inspections, 0),
    latencyMs: { p50: percentile(latencies, 0.50), p95: percentile(latencies, 0.95) },
    cases: results.map(row => ({ attemptId: row.attemptId, timestamp: row.frame.timestamp,
      compact: row.compact, localModel: row.decision.region ?? null,
      evidenceVerdict: row.decision.region === undefined ? 'INVALID_TOOL_CALL'
        : opticalVerdict(row.frame, row.decision.region, reasonerModule),
    })),
    sameObservations: {
      noActionControl: scorePolicy(results, labels, reasonerModule, () => null),
      compact: scorePolicy(results, labels, reasonerModule, row => row.compact),
      localModel: scorePolicy(results, labels, reasonerModule, row => row.decision.region),
    },
  };
}

function summarizeVariants(attempts) {
  return Object.fromEntries(['baseline', 'biomind'].map(variant => {
    const group = attempts.filter(attempt => attempt.variant === variant);
    const delays = group.flatMap(({ capture }) => Number.isFinite(capture?.firstSignalMs) && Number.isFinite(capture?.cameraReadyMs) &&
      capture.firstSignalMs >= capture.cameraReadyMs ? [capture.firstSignalMs - capture.cameraReadyMs] : []);
    return [variant, {
      attempts: group.length,
      routerConfirmed: group.filter(({ capture }) => Number.isFinite(capture?.firstSignalMs)).length,
      attemptsWithCameraToSignalTime: delays.length,
      cameraReadyToFirstSignalMs: { p50: percentile(delays, 0.50), p95: percentile(delays, 0.95) },
    }];
  }));
}

export async function runLab(attempts, rawLabels, options = {}) {
  const labels = validateLabels(rawLabels, attempts);
  const reasonerModule = await loadReasoner();
  const runs = attempts.map(attempt => simulateCompact(attempt, reasonerModule));
  const rows = runs.flatMap(run => run.rows);
  const attemptsReport = attempts.map((attempt, index) => describeAttempt(attempt, runs[index].matchingApplied));
  return {
    format: 'biomind-lab-report@1',
    evidence: 'retrospective_recorded_acquisition',
    referencePpg: 'unavailable_in_acquisition_export',
    outcomeAttribution: 'observational_only',
    replay: 'real_acquisition_reasoner_on_exported_observations_with_fresh_prior_per_attempt',
    attempts: attemptsReport,
    recordedVariantSummary: summarizeVariants(attemptsReport),
    policiesOnRecordedObservations: {
      noActionControl: scorePolicy(rows, labels, reasonerModule, () => null),
      compact: scorePolicy(rows, labels, reasonerModule, row => row.compact),
    },
    localShadow: options.endpoint ? await runShadow(rows, labels, reasonerModule, options) : null,
    interpretation: [
      'The no-action control evaluates waiting on the same recorded observations. It does not simulate what the camera would have seen without intervention.',
      'Supported proposals satisfy optical gates on the recorded frame. This does not establish improvement, a valid pulse, or a clinical reading.',
      'Router-confirmed first signal uses the app evidence gate and has no independent PPG reference in this format.',
      'Missing or dropped events and truncated attempts can limit the comparison. Recorded variant groups are not assigned by this tool.',
      'The compact replay confirms only exact matches to recorded applied probes. The offline runner receives all exported observations and cannot reproduce worker scheduling or an unexported prior.',
    ],
  };
}

export async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' },
    labels: { type: 'string' },
    endpoint: { type: 'string' },
    model: { type: 'string' },
    'max-model-decisions': { type: 'string', default: '24' },
    'request-timeout-ms': { type: 'string', default: String(DEFAULT_REQUEST_TIMEOUT_MS) },
  } });
  if (values.help) { console.log(USAGE); return; }
  requireValue(positionals.length > 0, 'Indicá al menos un archivo EXPORT.json. Usá --help para ver el formato.');
  requireValue(Boolean(values.endpoint) === Boolean(values.model?.trim()), 'Usá --endpoint y --model juntos.');
  const maxModelDecisions = Number(values['max-model-decisions']);
  requireValue(Number.isInteger(maxModelDecisions) && isBetween(maxModelDecisions, 1, 100),
    '--max-model-decisions debe ser un entero entre 1 y 100.');
  const requestTimeoutMs = Number(values['request-timeout-ms']);
  requireValue(Number.isInteger(requestTimeoutMs) && isBetween(requestTimeoutMs, 100, 60000),
    '--request-timeout-ms debe ser un entero entre 100 y 60000.');
  const endpoint = values.endpoint ? localChatEndpoint(values.endpoint) : undefined;
  const inputs = await Promise.all(positionals.map(readJson));
  const attempts = inputs.flatMap((input, index) => validateExport(normalizeExport(input, index + 1)).attempts);
  validateExport({ schema: EXPORT_SCHEMA, attempts });
  const labels = values.labels ? await readJson(values.labels) : undefined;
  const report = await runLab(attempts, labels, { endpoint, model: values.model, maxModelDecisions, requestTimeoutMs });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`BioMind Lab: ${error.message}`);
    process.exitCode = 1;
  });
}
