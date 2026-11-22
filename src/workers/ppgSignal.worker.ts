import { PPGSignalProcessor } from '../modules/signal-processing/PPGSignalProcessor';
import type { ProcessedSignal, ProcessingError } from '../types/signal';
import type { CameraCaptureState, MotionObservation } from '../types/measurements';
import { PpgToEcgEstimator } from '../lib/models/ppgToEcg';

let processor: PPGSignalProcessor | null = null;
let ecgEstimator: PpgToEcgEstimator | null = null;
// El Worker es permanente; la identidad de sesión NO lo es.
let processingSession = 0;
let frameSession: number | null = null;

// Escuchar mensajes del hilo principal
self.onmessage = async (event: MessageEvent) => {
  const { type, data } = event.data;

  try {
    switch (type) {
      case 'init': {
        try {
          ecgEstimator = new PpgToEcgEstimator();
        } catch {
          // El modelo accesorio no puede impedir que arranque la medición PPG.
          ecgEstimator = null;
        }
        const onSignalReady = (signal: ProcessedSignal) => {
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
          self.postMessage({
            type: 'signalReady',
            data: {
              signal,
              rgbStats: processor ? processor.getRGBStats() : null,
              backpressureState: processor ? processor.getBackpressureState() : null,
              session: frameSession,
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
        if (data?.backpressureConfig) {
          processor.setBackpressureConfig(data.backpressureConfig);
        }
        self.postMessage({ type: 'initialized' });
        break;
      }

      case 'start':
        if (processor) {
          processingSession = data?.session ?? 0;
          ecgEstimator?.reset();
          processor.start();
          self.postMessage({ type: 'started', data: { session: processingSession } });
        }
        break;

      case 'stop': {
        processingSession = 0;
        if (processor) {
          ecgEstimator?.reset();
          processor.stop();
          self.postMessage({ type: 'stopped', data: { session: data?.session } });
        }
        break;
      }

      case 'processFrame': {
        const { imageData, timestamp, captureState, session } = data as {
          imageData: ImageData; timestamp?: number;
          captureState?: CameraCaptureState; session: number;
        };
        if (!processor || !processor.isProcessing || session !== processingSession) {
          self.postMessage({ type: 'frameProcessed', data: { session } });
          return;
        }
        frameSession = session;
        try {
          processor.processFrame(imageData, timestamp, captureState);
        } finally {
          frameSession = null;
          // No entregar un ACK viejo como permiso para usar otra sesión.
          self.postMessage({ type: 'frameProcessed', data: { session } });
        }
        break;
      }

      case 'motion': {
        if (!processor) return;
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

      default:
        // Tipo de mensaje no reconocido - ignorado silenciosamente
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      data: {
        code: 'WORKER_INTERNAL_ERROR',
        message: error instanceof Error ? error.message : String(error)
      }
    });
  }
};

