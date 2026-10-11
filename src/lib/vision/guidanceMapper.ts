import type {
  FaceGeometryScore,
  FingerGeometryScore,
  VisionContactHint,
  VisionStatus,
} from './visionTypes';
import type { ContactVerdict } from '@/lib/optics/contactModel';

// Re-export de la fusión conjuntiva: el mapper es el consumidor canónico de
// la evidencia (la guía nunca aprueba sin señal). Esto además integra el
// módulo en el grafo de imports (guardrail check:orphans).
export { fuseVisionEvidence } from './visionEvidence';

export interface CoachingResult {
  action: string;
  detail: string;
  tone: 'ok' | 'info' | 'warn' | 'danger';
}

/**
 * Mapea la puntuación geométrica del dedo y el veredicto del modelo de contacto
 * a una instrucción imperativa corta para el usuario.
 *
 * Mantiene la honestidad conjuntiva: la geometría NUNCA invalida un veredicto de
 * señal malo, pero ayuda al usuario a corregir la posición cuando la señal
 * aún no se ha estabilizado.
 */
export function mapFingerGuidance(
  geo: FingerGeometryScore,
  verdict: ContactVerdict
): CoachingResult {
  // Honestidad conjuntiva: sin evidencia de señal (UNKNOWN / NO_CONTACT) la
  // geometría nunca aprueba. El tono nunca sube por geometría.
  if (verdict === 'UNKNOWN') {
    return {
      action: 'Midiendo contacto...',
      detail: 'Mantén la yema estable sobre el lente mientras se reúne evidencia.',
      tone: 'info',
    };
  }

  if (verdict === 'TOO_FIRM') {
    return {
      action: 'Afloja la presión',
      detail: 'Estás apretando demasiado el lente. Reduce la fuerza para dejar fluir el pulso capilar.',
      tone: 'warn',
    };
  }

  if (verdict === 'NO_CONTACT') {
    return {
      action: 'Coloca la yema sobre el lente',
      detail: 'Cubre completamente la cámara trasera y el flash con la yema del dedo.',
      tone: 'info',
    };
  }

  if (verdict === 'TOO_LIGHT') {
    return {
      action: 'Apoya la yema completa',
      detail: 'Cubre todo el lente sin apretar para evitar fugas de luz.',
      tone: 'info',
    };
  }

  if (geo.centering < 0.5) {
    return {
      action: 'Centra la yema en el lente',
      detail: 'Desplaza ligeramente el dedo hacia el centro de la cámara.',
      tone: 'info',
    };
  }

  if (geo.coverage < 0.4) {
    return {
      action: 'Cubre mejor el sensor',
      detail: 'Apoya la yema completa de forma uniforme sin dejar fugas de luz.',
      tone: 'info',
    };
  }

  if (verdict === 'OPTIMAL') {
    return {
      action: 'Ajuste Óptimo. Sostén',
      detail: 'Contacto perfecto y pulso detectado. Mantén la posición sin moverte.',
      tone: 'ok',
    };
  }

  return {
    action: 'Midiendo pulso...',
    detail: 'Mantén la yema estable sobre el lente mientras calculamos las constantes.',
    tone: 'info',
  };
}

/**
 * Mapea la puntuación geométrica del rostro a orientación en modo Gym / rPPG.
 */
export function mapFaceGuidance(
  geo: FaceGeometryScore,
  faceDetected: boolean
): CoachingResult {
  if (!faceDetected || geo.boxFill < 0.1) {
    return {
      action: 'Coloca tu rostro en el enmarcado',
      detail: 'Mantén el rostro a 30-60 cm de la cámara frontal con iluminación uniforme.',
      tone: 'info',
    };
  }

  if (geo.frontality < 0.5) {
    return {
      action: 'Mira de frente a la cámara',
      detail: 'Alinea la cara hacia el centro para que la frente y los pómulos sean visibles.',
      tone: 'warn',
    };
  }

  if (geo.stability < 0.4) {
    return {
      action: 'Mantén la cara quieta',
      detail: 'Evita movimientos bruscos para estabilizar la lectura de hemoglobina.',
      tone: 'info',
    };
  }

  return {
    action: 'Rostro encuadrado. Midiendo',
    detail: 'Detección facial estable. Analizando variaciones micro-vascularizadas.',
    tone: 'ok',
  };
}

/**
 * Empaqueta la pista geométrica para el procesador de señal.
 */
export function visionHintForProcessor(
  geometryOverall: number,
  status: VisionStatus,
  nowMs: number
): VisionContactHint {
  return {
    geometryOverall,
    status,
    timestampMs: nowMs,
  };
}
