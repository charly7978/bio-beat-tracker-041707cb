import { PPGSignalProcessor } from '../modules/signal-processing/PPGSignalProcessor';
import type { ProcessedSignal, ProcessingError } from '../types/signal';
import type { CameraCaptureState, MotionObservation } from '../types/measurements';
import { PpgToEcgEstimator } from '../lib/models/ppgToEcg';
import { AcquisitionBroker } from '../lib/finger/acquisitionBroker';
import type { AcquisitionLabEvent, AcquisitionLabOptions } from '../lib/finger/acquisitionLabEvents';
import { ppgPerf } from '../utils/logger';

let processor: PPGSignalProcessor | null = null;
let ecgEstimator: PpgToEcgEstimator | null = null;
let acquisitionBroker: AcquisitionBroker | null = null;
let labOptions: AcquisitionLabOptions | null = null;
let labFrameId = 0;
let activeRunId: number | null = null;
let lensEvidence: CameraCaptureState["lensPulse"];
let lastPerfStagePush = 0;

function recordLabEvent(event: AcquisitionLabEvent): void {
  if (!labOptions) return;
  self.postMessage({ type: 'acquisitionLabEvent', data: { token: labOptions.token, event } });
}

// Escuchar mensajes del hilo principal
self.onmessage = async (event: MessageEvent) => {
  const { type, data, runId } = event.data;

  try {
    switch (type) {
      case 'init': {
        acquisitionBroker?.stop();
        labOptions = null;
        try {
          ecgEstimator = new PpgToEcgEstimator();
        } catch {
          // El modelo accesorio no puede impedir que arranque la medición PPG.
          ecgEstimator = null;
        }
        const onSignalReady = (signal: ProcessedSignal) => {
          if(signal.diagnostics && signal.fingerDetected && lensEvidence) signal.diagnostics.lensPulse=lensEvidence;
          try {
            signal.ecgEstimate = ecgEstimator?.ingest(signal) ?? {
              modelId: 'ppg-to-ecg', status: 'INSUFFICIENT', samples: [], latencyMs: 0, reason: 'MODEL_ERROR',
            };
          } catch {
            ecgEstimator?.reset();
            signal.ecgEstimate = {
              modelId: 'ppg-to-ecg', status: 'INSUFFICIENT', samples: [], latencyMs: 0, reason: 'MODEL_ERROR',
            };
          }
          // Serializar el resultado junto con las estadísticas necesarias
          const now = performance.now();
          const workerPerfStages = now - lastPerfStagePush >= 2000
            ? (lastPerfStagePush = now, ppgPerf.snapshot().stages)
            : undefined;
          self.postMessage({
            type: 'signalReady',
            runId: activeRunId,
            data: {
              signal,
              rgbStats: processor ? processor.getRGBStats() : null,
              backpressureState: processor ? processor.getBackpressureState() : null,
              workerPerfStages,
              frameAck: labOptions === null
            }
          });
        };

        const onError = (error: ProcessingError) => {
          self.postMessage({
            type: 'error',
            data: error
          });
        };

        processor = new PPGSignalProcessor(onSignalReady, onError);
        acquisitionBroker = new AcquisitionBroker(
          processor,
          recordLabEvent,
          (result) => self.postMessage({ type: 'bioMindActionResult', data: result }),
        );
        if (data?.backpressureConfig) {
          processor.setBackpressureConfig(data.backpressureConfig);
        }
        self.postMessage({ type: 'initialized' });
        break;
      }

      case 'start':
        if (processor && Number.isSafeInteger(runId)) {
          activeRunId = runId;
          lensEvidence=undefined;
          processor.setCameraRuntimeHints(undefined);
          ecgEstimator?.reset();
          labOptions = data?.acquisitionLab ?? null;
          labFrameId = 0;
          processor.setAcquisitionTraceEnabled(labOptions !== null);
          processor.start();
          if (labOptions?.variant !== 'baseline') acquisitionBroker?.start();
          self.postMessage({ type: 'started' });
        }
        break;

      case 'stop':
        if (processor && runId === activeRunId) {
          ecgEstimator?.reset();
          acquisitionBroker?.stop();
          processor.setAcquisitionTraceEnabled(false);
          processor.stop();
          const token = labOptions?.token;
          labOptions = null;
          activeRunId = null;
          lensEvidence=undefined;
          self.postMessage({ type: 'stopped', runId, data: { acquisitionLabToken: token } });
        }
        break;

      case 'processFrame': {
        if (!processor || !processor.isProcessing || runId !== activeRunId) {
          self.postMessage({ type: 'frameProcessed', runId });
          return;
        }
        const { imageData, timestamp, captureState } = data as { imageData: ImageData; timestamp?: number; captureState?: CameraCaptureState };
        try {
          lensEvidence=captureState?.settling?undefined:captureState?.lensPulse;
          processor.processFrame(imageData, timestamp, captureState);
        } finally {
          // En captura normal signalReady ya incluye frameAck y no exige un
          // segundo postMessage por frame. El lab conserva frameProcessed
          // para su ACK con metadatos de adquisición.
          if (labOptions) {
            const data = {
              token: labOptions.token,
              event: { type: 'frame', frameId: ++labFrameId, captureTimestamp: timestamp } satisfies AcquisitionLabEvent,
            };
            self.postMessage({ type: 'frameProcessed', runId, data });
          }
        }
        acquisitionBroker?.afterFrame(labOptions !== null);
        break;
      }

      case 'motion': {
        if (!processor || !processor.isProcessing || runId !== activeRunId) return;
        // Mantener el reloj de la página: también es el de processFrame(timestamp).
        processor.ingestMotionSample(data as MotionObservation);
        break;
      }

      case 'setCameraRuntimeHints':
        if (processor) {
          processor.setCameraRuntimeHints(data);
        }
        break;

      case 'setBackpressureConfig':
        if (processor) {
          const newCfg = processor.setBackpressureConfig(data);
          self.postMessage({
            type: 'backpressureConfigChanged',
            data: newCfg
          });
        }
        break;

      case 'bioMindRegion': {
        const request = data as { requestId: number; region: number; observedAtMs: number };
        acquisitionBroker?.submitBioMindRegion(request.requestId, request.region, request.observedAtMs);
        break;
      }

      default:
        // Tipo de mensaje no reconocido - ignorado silenciosamente
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      runId,
      data: {
        code: 'WORKER_INTERNAL_ERROR',
        message: error instanceof Error ? error.message : String(error)
      }
    });
  }
};

