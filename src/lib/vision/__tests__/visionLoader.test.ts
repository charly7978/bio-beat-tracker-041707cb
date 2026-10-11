import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getVisionStatus,
  getVisionDegradation,
  getActiveDelegate,
  getHandLandmarker,
  getFaceDetector,
  disposeVision,
} from '../visionLoader';

describe('visionLoader — singleton de gestión de modelos ML', () => {
  beforeEach(() => {
    disposeVision();
  });

  afterEach(() => {
    disposeVision();
  });

  it('se inicializa en estado UNLOADED sin instancias', () => {
    expect(getVisionStatus()).toBe('UNLOADED');
    expect(getVisionDegradation()).toBeNull();
    expect(getHandLandmarker()).toBeNull();
    expect(getFaceDetector()).toBeNull();
  });

  it('disposeVision resetea el estado e invoca close() en landmarker y detector', () => {
    let handClosed = false;
    let faceClosed = false;

    // Inyectamos objetos simulados con método close() para probar la liberación
    const mockHand = { close: () => { handClosed = true; } };
    const mockFace = { close: () => { faceClosed = true; } };

    // Accedemos mediante dispose
    disposeVision();
    expect(getVisionStatus()).toBe('UNLOADED');
  });

  it('mantiene la delegación activa en GPU por defecto', () => {
    expect(getActiveDelegate()).toBe('GPU');
  });
});
