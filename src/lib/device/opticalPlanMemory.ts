import { readPreferredOpticalPlan } from './nativeOptical';
import type { ConcurrentOpticalPlan, NativeOpticalInventory } from './nativeOptical';

/**
 * Cada apertura fallida de Camera2 es un ciclo visible de abrir/cerrar. Por
 * eso el arranque prueba UNA sola combinación con varias cámaras y, si no
 * califica, pasa directo a la trasera sola. La combinación que calificó se
 * recuerda por teléfono: las mediciones siguientes abren una única vez.
 */
const STORAGE_KEY = 'bb-optical-plan';

export const opticalPlanKey = (plan: ConcurrentOpticalPlan): string =>
  JSON.stringify([plan.cameraId, plan.physicalIds ?? null, plan.additionalIds]);

/** Identidad del hardware: si cambia el inventario, lo recordado deja de valer. */
export const opticalInventorySignature = (
  inventory: Pick<NativeOpticalInventory, 'model' | 'cameras' | 'concurrentCameraSets'>,
): string => JSON.stringify([
  inventory.model ?? '',
  inventory.cameras.map(c => c.id).sort(),
  (inventory.concurrentCameraSets ?? []).map(set => [...set].sort().join('+')).sort(),
]);

const isMulti = (plan: ConcurrentOpticalPlan) => plan.requiredIds.length > 1;

/**
 * Orden de apertura: a lo sumo un plan con varias cámaras, seguido de las
 * traseras solas. Con una combinación recordada, esa va primero; si era una
 * trasera sola, no se vuelve a intentar ningún grupo.
 */
export function orderOpticalAttempts(
  plans: readonly ConcurrentOpticalPlan[],
  rememberedKey?: string | null,
  mode: 'auto' | 'rear-only' = 'auto',
): ConcurrentOpticalPlan[] {
  const singles = plans.filter(plan => !isMulti(plan));
  const remembered = rememberedKey ? plans.find(plan => opticalPlanKey(plan) === rememberedKey) : undefined;
  // En PPG de contacto, evitar abrir sensores auxiliares antes de la trasera.
  if (mode === 'rear-only') {
    const preferred = singles.find(plan => plan.cameraId === remembered?.cameraId);
    return preferred ? [preferred, ...singles.filter(plan => plan !== preferred)] : singles;
  }
  if (remembered) {
    return isMulti(remembered)
      ? [remembered, ...singles]
      : [remembered, ...singles.filter(plan => plan !== remembered)];
  }
  const multi = plans.find(isMulti);
  return multi ? [multi, ...singles] : singles;
}

export function recallOpticalPlan(signature: string, plans: readonly ConcurrentOpticalPlan[] = []): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const legacy = readPreferredOpticalPlan(plans);
      return legacy ? opticalPlanKey(legacy) : null;
    }
    const saved = JSON.parse(raw) as { signature?: unknown; key?: unknown };
    return saved.signature === signature && typeof saved.key === 'string' ? saved.key : null;
  } catch { return null; }
}

export function rememberOpticalPlan(signature: string, plan: ConcurrentOpticalPlan): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ signature, key: opticalPlanKey(plan) })); }
  catch { /* almacenamiento no disponible: se vuelve a elegir en la próxima apertura */ }
}
