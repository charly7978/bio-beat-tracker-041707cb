/**
 * Tests de integración de la guía dactilar con el render principal.
 *
 * Verifica que la guía se integre correctamente en 2D y 3D, que el mapeo del
 * centroide funcione con diferentes aspect ratios, y que las transiciones de fase
 * manejen correctamente el tamaño de la lente.
 */

import { describe, it, expect } from 'vitest';
import {
  calibrationLensRadius,
  CALIBRATION_MAX_RADIUS,
  pipLensRadius,
  PIP_RADIUS_LARGE,
  PIP_RADIUS_SMALL,
  mapFrameToLens,
  resolveLensReadout,
  type LensGuideReadout,
  type LensPhase,
} from '../lensGuide';
import { lensGuideFrame } from '../lensGuideRenderer';

describe('lensGuideIntegration', () => {
  describe('calibrationLensRadius', () => {
    it('debe respetar radio mínimo en plots pequeños', () => {
      const radius = calibrationLensRadius(320, 480);
      expect(radius).toBeGreaterThanOrEqual(72); // CALIBRATION_MIN_RADIUS
    });

    it('debe respetar radio máximo en plots grandes', () => {
      const radius = calibrationLensRadius(1920, 1080);
      expect(radius).toBeLessThanOrEqual(CALIBRATION_MAX_RADIUS);
    });

    it('debe limitarse por ancho en plots estrechos', () => {
      const radius = calibrationLensRadius(300, 800);
      const maxWidth = 300 * 0.5 - 6; // sin margen
      expect(radius).toBeLessThanOrEqual(maxWidth);
    });

    it('debe limitarse por alto en plots bajos', () => {
      const radius = calibrationLensRadius(1200, 300);
      const maxHeight = 300 * 0.5 - 6; // sin margen
      expect(radius).toBeLessThanOrEqual(maxHeight);
    });
  });

  describe('pipLensRadius', () => {
    it('debe usar radio pequeño en plots estrechos', () => {
      const radius = pipLensRadius(350);
      expect(radius).toBe(PIP_RADIUS_SMALL);
    });

    it('debe usar radio grande en plots anchos', () => {
      const radius = pipLensRadius(400);
      expect(radius).toBe(PIP_RADIUS_LARGE);
    });
  });

  describe('mapFrameToLens', () => {
    it('debe mapear centroide correctamente en frame cuadrado 4:3', () => {
      const result = mapFrameToLens(0.5, 0.5, 640, 480);
      expect(result).not.toBeNull();
      expect(result?.u).toBeCloseTo(0.5, 0.01);
      expect(result?.v).toBeCloseTo(0.5, 0.01);
    });

    it('debe mapear centroide correctamente en frame ancho 16:9', () => {
      const result = mapFrameToLens(0.5, 0.5, 1280, 720);
      expect(result).not.toBeNull();
      // El crop cuadrado centrado de 720×720: el centro sigue siendo 0.5,0.5
      expect(result?.u).toBeCloseTo(0.5, 0.01);
      expect(result?.v).toBeCloseTo(0.5, 0.01);
    });

    it('debe manejar centroide fuera del crop cuadrado', () => {
      // En 16:9, x=0.9 está fuera del crop cuadrado (se centra en ancho)
      const result = mapFrameToLens(0.9, 0.5, 1280, 720);
      expect(result).toBeNull();
    });

    it('debe devolver null para coordenadas inválidas', () => {
      expect(mapFrameToLens(1.5, 0.5, 640, 480)).toBeNull();
      expect(mapFrameToLens(0.5, 1.5, 640, 480)).toBeNull();
      expect(mapFrameToLens(0.5, 0.5, 0, 480)).toBeNull();
      expect(mapFrameToLens(0.5, 0.5, 640, 0)).toBeNull();
    });

    it('debe manejar frame portrait 720×1280', () => {
      const result = mapFrameToLens(0.5, 0.5, 720, 1280);
      expect(result).not.toBeNull();
      // El crop cuadrado centrado de 720×720: el centro sigue siendo 0.5,0.5
      expect(result?.u).toBeCloseTo(0.5, 0.01);
      expect(result?.v).toBeCloseTo(0.5, 0.01);
    });
  });

  describe('resolveLensReadout', () => {
    it('debe mapear correctamente desde props del pipeline', () => {
      const readout = resolveLensReadout({
        isFingerDetected: true,
        measurementMode: 'finger',
        diagnostics: {
          fingerPressure: 'IDEAL',
          coverageRatio: 0.25,
          acquisitionProgress: 0.75,
          fingerCenter: { x: 0.5, y: 0.5 },
        },
      });

      expect(readout.detected).toBe(true);
      expect(readout.pressure).toBe('IDEAL');
      expect(readout.coverage).toBe(0.25);
      expect(readout.progress).toBe(0.75);
      expect(readout.fingerCenter).toEqual({ x: 0.5, y: 0.5 });
    });

    it('debe omitir fingerCenter cuando no existe', () => {
      const readout = resolveLensReadout({
        isFingerDetected: true,
        measurementMode: 'finger',
        diagnostics: {
          fingerPressure: 'IDEAL',
          coverageRatio: 0.25,
          acquisitionProgress: 0.75,
        },
      });

      expect(readout.fingerCenter).toBeUndefined();
    });

    it('debe usar faceDetected en modo gym', () => {
      const readout = resolveLensReadout({
        isFingerDetected: false,
        faceDetected: true,
        measurementMode: 'gym',
        diagnostics: {
          fingerPressure: 'IDEAL',
          coverageRatio: 0.25,
          acquisitionProgress: 0.75,
        },
      });

      expect(readout.detected).toBe(true);
    });
  });

  describe('lensGuideFrame', () => {
    it('debe construir frame completo con todos los parámetros', () => {
      const frame = lensGuideFrame({
        cx: 100,
        cy: 100,
        radius: 50,
        phase: 'CALIBRATION',
        readout: {
          detected: true,
          pressure: 'IDEAL',
          coverage: 0.25,
          progress: 0.75,
        },
        frameW: 640,
        frameH: 480,
        now: 1000,
        reducedMotion: false,
        pulse: 0.5,
        appear: 0.8,
        lock: 0.3,
      });

      expect(frame.cx).toBe(100);
      expect(frame.cy).toBe(100);
      expect(frame.radius).toBe(50);
      expect(frame.phase).toBe('CALIBRATION');
      expect(frame.frameW).toBe(640);
      expect(frame.frameH).toBe(480);
      expect(frame.now).toBe(1000);
      expect(frame.reducedMotion).toBe(false);
      expect(frame.pulse).toBe(0.5);
      expect(frame.appear).toBe(0.8);
      expect(frame.lock).toBe(0.3);
    });

    it('debe usar tilt=1 por defecto (2D)', () => {
      const frame = lensGuideFrame({
        cx: 100,
        cy: 100,
        radius: 50,
        phase: 'CALIBRATION',
        readout: { detected: false },
        frameW: 640,
        frameH: 480,
        now: 1000,
        reducedMotion: false,
        appear: 1,
        lock: 1,
      });

      expect(frame.tilt).toBe(1);
    });

    it('debe aceptar tilt personalizado (3D)', () => {
      const frame = lensGuideFrame({
        cx: 100,
        cy: 100,
        radius: 50,
        tilt: 0.3,
        phase: 'CALIBRATION',
        readout: { detected: false },
        frameW: 640,
        frameH: 480,
        now: 1000,
        reducedMotion: false,
        appear: 1,
        lock: 1,
      });

      expect(frame.tilt).toBe(0.3);
    });
  });

  describe('transiciones de fase y tamaño de lente', () => {
    it('debe usar calibrationLensRadius en SEARCHING/STABILIZING', () => {
      const plotW = 380;
      const plotH = 600;
      const radius1 = calibrationLensRadius(plotW, plotH);
      const radius2 = pipLensRadius(plotW);

      // En calibración debe ser más grande que en PIP
      expect(radius1).toBeGreaterThan(radius2);
    });

    it('debe usar pipLensRadius en READY', () => {
      const plotW = 380;
      const radius = pipLensRadius(plotW);
      expect(radius).toBe(PIP_RADIUS_LARGE); // PIP_RADIUS_LARGE para plot ancho
    });

    it('debe usar pipRadius pequeño en plot estrecho', () => {
      const plotW = 350;
      const radius = pipLensRadius(plotW);
      expect(radius).toBe(PIP_RADIUS_SMALL); // PIP_RADIUS_SMALL
    });
  });

  describe('reduced-motion', () => {
    it('debe respetar reduced-motion en la guía', () => {
      // Verificar que la guía tiene lógica para reduced-motion
      // (esto se prueba en lensGuide.test.ts, pero verificamos aquí la integración)
      const frame = lensGuideFrame({
        cx: 100,
        cy: 100,
        radius: 50,
        phase: 'CALIBRATION',
        readout: { detected: false },
        frameW: 640,
        frameH: 480,
        now: 1000,
        reducedMotion: true,
        appear: 1,
        lock: 1,
      });

      expect(frame.reducedMotion).toBe(true);
    });
  });
});
