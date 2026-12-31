import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runNode = promisify(execFile);
const cli = fileURLToPath(new URL('./biomind-lab.mjs', import.meta.url));
const center = { x: 0.5, y: 0.5 };
const regionCenter = { x: 0.2, y: 0.3 };

function fixture() {
  const empty = { sampledPixels: 100, tissuePixels: 0, tissueRatio: 0, meanRed: 140,
    meanGreen: 140, clippedRatio: 0, underexposedRatio: 0, centroid: null };
  const rich = { ...empty, tissuePixels: 80, tissueRatio: 0.8, meanRed: 170, meanGreen: 85, centroid: regionCenter };
  const optics = { quadrants: [rich, empty, empty, empty] };
  const success = { regime: 1, maskedByCamera: false, moving: false, optics };
  const observations = [0, 100, 200, 300, 400].map((timestamp, requestId) => ({
    type: 'observation', atMs: timestamp + 10, requestId,
    snapshot: { ...success, timestamp, anchor: center, verified: false },
  }));
  const probe = { regime: 1, timestamp: 400, region: 0, centroid: regionCenter };
  return {
    format: 'bio-beat-acquisition@1', variant: 'biomind', durationMs: 800, endReason: 'completed',
    referenceAvailable: false, droppedEvents: 0, cameraReadyMs: 70, firstSignal: { atMs: 650, epoch: 2 },
    frames: { acked: 24, timed: 24, gapsOver100Ms: 0 },
    events: [...observations,
      { type: 'proposal', atMs: 418, requestId: 4, probe },
      { type: 'application', atMs: 420, requestId: 4, probe, applied: true },
      { type: 'observation', atMs: 510, requestId: 5,
        snapshot: { ...success, timestamp: 500, anchor: regionCenter, verified: true, verifiedRegion: 0 } },
      { type: 'outcome', atMs: 520, requestId: 4, probe, outcome: 'verified' },
    ],
  };
}

async function files(t, trace = fixture()) {
  const directory = await mkdtemp(join(tmpdir(), 'biomind-lab-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const attempt = join(directory, 'biomind.json');
  const baseline = join(directory, 'baseline.json');
  const labels = join(directory, 'labels.json');
  await Promise.all([
    writeFile(attempt, JSON.stringify(trace)),
    writeFile(baseline, JSON.stringify({ ...fixture(), variant: 'baseline', endReason: 'camera_error',
      cameraReadyMs: undefined, firstSignal: undefined, frames: { acked: 0, timed: 0, gapsOver100Ms: 0 }, events: [] })),
    writeFile(labels, JSON.stringify({ format: 'bio-beat-acquisition-labels@1', schema: 'bio-beat-acquisition-labels@1',
      labels: [{ attemptId: 'export-1-attempt-1', timestamp: 400, acceptableRegions: [0] },
        { attemptId: 'export-1-attempt-1', timestamp: 500, acceptableRegions: [null] }] })),
  ]);
  return { attempt, baseline, labels };
}

test('replays real compact policy on versioned exports and reports only observed outcomes', async t => {
  const { attempt, baseline, labels } = await files(t);
  const { stdout } = await runNode(process.execPath, [cli, attempt, baseline, '--labels', labels]);
  const report = JSON.parse(stdout);
  assert.equal(report.referencePpg, 'unavailable_in_acquisition_export');
  assert.equal(report.outcomeAttribution, 'observational_only');
  assert.equal(report.attempts[0].firstVerifiedAtMs, 500);
  assert.equal(report.attempts[0].replayMatchedApplied, 1);
  assert.deepEqual(report.attempts[0].capture.probeOutcomes, { verified: 1, not_recovered: 0, inconclusive: 0 });
  assert.deepEqual(report.attempts[0].capture.probeRollbacks, { restored: 0, skipped: 0 });
  assert.equal(report.attempts[1].observations, 0);
  assert.equal(report.recordedVariantSummary.biomind.cameraReadyToFirstSignalMs.p50, 580);
  assert.equal(report.recordedVariantSummary.baseline.cameraReadyToFirstSignalMs.p95, null);
  assert.equal(report.policiesOnRecordedObservations.compact.supportedProposals, 1);
  assert.equal(report.policiesOnRecordedObservations.compact.manualLabels.agreements, 2);
  assert.equal(report.policiesOnRecordedObservations.noActionControl.manualLabels.agreements, 1);
  assert.equal(report.localShadow, null);
});

test('permits one local tool inspection and evaluates the same cases against both controls', async t => {
  const { attempt, labels } = await files(t);
  const requests = [];
  const tools = ['inspect_region', 'propose_region', 'wait'];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ path: request.url, body });
    const ordinal = requests.length - 1;
    const args = ordinal < 2 ? { region: 0 } : {};
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: `local_${ordinal}`, type: 'function',
      function: { name: tools[ordinal], arguments: JSON.stringify(args) } }] } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const { stdout } = await runNode(process.execPath, [cli, attempt, '--labels', labels,
    '--endpoint', endpoint, '--model', 'local-fixture', '--max-model-decisions', '2']);
  const shadow = JSON.parse(stdout).localShadow;
  assert.equal(requests.length, 3);
  assert.equal(requests[0].path, '/v1/chat/completions');
  assert.equal(requests[1].body.messages.at(-1).role, 'tool');
  assert.equal(JSON.parse(requests[1].body.messages.at(-1).content).meanGreen, 85);
  assert.equal(requests[1].body.tools.some(tool => tool.function.name === 'inspect_region'), false);
  assert.equal(requests[0].body.messages[1].content.includes('export-1-attempt-1'), false);
  assert.equal(shadow.inspections, 1);
  assert.equal(shadow.sameObservations.localModel.manualLabels.agreements, 2);
  assert.equal(shadow.sameObservations.noActionControl.manualLabels.agreements, 1);
});

test('rejects non-local endpoints and malformed trace with actionable errors', async t => {
  const trace = fixture();
  trace.events[0].snapshot.optics.quadrants[0].clippedRatio = 1.5;
  const { attempt } = await files(t, trace);
  await assert.rejects(runNode(process.execPath, [cli, attempt, '--endpoint', 'https://remote.example/v1',
    '--model', 'local-fixture']), { stderr: /loopback/ });
  await assert.rejects(runNode(process.execPath, [cli, attempt]), { stderr: /clippedRatio debe estar entre 0 y 1/ });
});
