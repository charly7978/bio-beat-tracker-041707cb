import { PPGSignalProcessor } from '../modules/signal-processing/PPGSignalProcessor';
import type { ProcessedSignal, ProcessingError } from '../types/signal';
import type { CameraCaptureState, MotionObservation } from '../types/measurements';
import { PpgToEcgEstimator } from '../lib/models/ppgToEcg';
import { AcquisitionBroker } from '../lib/finger/acquisitionBroker';
import type { AcquisitionLabEvent, AcquisitionLabOptions } from '../lib/finger/acquisitionLabEvents';

let processor: PPGSignalProcessor | null = null;
let ecgEstimator: PpgToEcgEstimator | null = null;
let acquisitionBroker: AcquisitionBroker | null = null;
let labOptions: AcquisitionLabOptions | null = null;
let labFrameId = 0;
let frameResult: {
  signal: ProcessedSignal;
  rgbStats: ReturnType<PPGSignalProcessor['getRGBStats']> | null;
  backpressureState: ReturnType<PPGSignalProcessor['getBackpressureState']> | null;
} | undefined;

function recordLabEvent(event: AcquisitionLabEvent): void {
  if (!labOptions) return;
  self.postMessage({ type: 'acquisitionLabEvent', data: { token: labOptions.token, event } });
}

// Escuchar mensajes del hilo principal
self.onmessage = async (event: MessageEvent) => {
  const { type, data } = event.data;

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
          // processFrame emite de forma síncrona: enviar muestra y ACK juntos.
          frameResult = {
            signal,
            rgbStats: processor ? processor.getRGBStats() : null,
            backpressureState: processor ? processor.getBackpressureState() : null,
          };
        };

        const onError = (error: ProcessingError) => {
          self.postMessage({
            type: 'error',
            data: error
          });
        };

        processor = new PPGSignalProcessor(onSignalReady, onError);
        acquisitionBroker = new AcquisitionBroker(processor, recordLabEvent);
        if (data?.backpressureConfig) {
          processor.setBackpressureConfig(data.backpressureConfig);
        }
        self.postMessage({ type: 'initialized' });
        break;
      }

      case 'start':
        if (processor) {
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
        if (processor) {
          ecgEstimator?.reset();
          acquisitionBroker?.stop();
          processor.setAcquisitionTraceEnabled(false);
          processor.stop();
          const token = labOptions?.token;
          labOptions = null;
          self.postMessage({ type: 'stopped', data: { acquisitionLabToken: token } });
        }
        break;

      case 'processFrame': {
        frameResult = undefined;
        if (!processor || !processor.isProcessing) {
          self.postMessage({ type: 'frameProcessed' });
          return;
        }
        const { imageData, timestamp, captureState } = data as { imageData: ImageData; timestamp?: number; captureState?: CameraCaptureState };
        try {
          processor.processFrame(imageData, timestamp, captureState);
        } finally {
          // Una entrega por cuadro, incluso sin señal o si el DSP falla.
          const acquisitionLab = labOptions ? {
            token: labOptions.token,
            event: { type: 'frame', frameId: ++labFrameId, captureTimestamp: timestamp } satisfies AcquisitionLabEvent,
          } : undefined;
          self.postMessage({ type: 'frameProcessed', data: { result: frameResult, acquisitionLab } });
          frameResult = undefined;
        }
        acquisitionBroker?.afterFrame(labOptions !== null);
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

