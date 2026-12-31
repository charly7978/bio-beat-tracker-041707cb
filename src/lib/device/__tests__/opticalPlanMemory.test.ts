import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBrowserStorageHarness } from '@/lib/__tests__/browserStorageHarness';
import { concurrentOpticalPlans } from '../nativeOptical';
import {
  opticalInventorySignature, opticalPlanKey, orderOpticalAttempts, recallOpticalPlan, rememberOpticalPlan,
} from '../opticalPlanMemory';

const cam = (id: string, flash = false, facing = 1) => ({ id, flash, facing, raw: false, manualSensor: false, fixed30: true });
const cameras = [
  { ...cam('4', true), physicalIds: ['0', '2'], physicalCameras: [cam('0'), cam('2')] },
  cam('0', true), cam('2'), cam('3'), cam('1', false, 0),
];
const sets = [['4', '1'], ['0', '1'], ['0', '3']];
const plans = concurrentOpticalPlans(cameras, sets);
const multiCount = (list: typeof plans) => list.filter(p => p.requiredIds.length > 1).length;

describe('Apertura de cámaras: un solo intento con varias', () => {
  it('en contacto abre solo traseras con flash aunque se haya guardado un grupo', () => {
    const group = plans.find(p => p.requiredIds.length > 1)!;
    const order = orderOpticalAttempts(plans, opticalPlanKey(group), 'rear-only');
    expect(order[0].cameraId).toBe(group.cameraId);
    expect(order.map(p => p.requiredIds)).toEqual([[group.cameraId], ...order.slice(1).map(p => [p.cameraId])]);
    expect(new Set(order.map(p => p.cameraId)).size).toBe(order.length);
    expect(order.every(p => cameras.some(c => c.id === p.cameraId && c.flash && c.facing === 1))).toBe(true);
  });

  it('el inventario ofrece más de un grupo, pero se intenta uno solo', () => {
    expect(multiCount(plans)).toBeGreaterThan(1);
    const order = orderOpticalAttempts(plans);
    expect(multiCount(order)).toBe(1);
    expect(order[0]).toBe(plans[0]);
    expect(order.slice(1).every(p => p.requiredIds.length === 1)).toBe(true);
    expect(order.length).toBeGreaterThan(1);
  });

  it('sin grupos disponibles abre directamente la trasera sola', () => {
    const bare = concurrentOpticalPlans(cameras, []).filter(p => p.requiredIds.length === 1);
    expect(orderOpticalAttempts(bare).every(p => p.requiredIds.length === 1)).toBe(true);
  });

  it('una trasera sola recordada va primero y no se reintenta ningún grupo', () => {
    const single = plans.filter(p => p.requiredIds.length === 1).at(-1)!;
    const order = orderOpticalAttempts(plans, opticalPlanKey(single));
    expect(order[0]).toBe(single);
    expect(multiCount(order)).toBe(0);
    expect(new Set(order).size).toBe(order.length);
  });

  it('un grupo recordado va primero y sigue siendo el único grupo', () => {
    const multi = plans.filter(p => p.requiredIds.length > 1).at(-1)!;
    const order = orderOpticalAttempts(plans, opticalPlanKey(multi));
    expect(order[0]).toBe(multi);
    expect(multiCount(order)).toBe(1);
  });

  it('una combinación recordada que ya no existe se ignora', () => {
    expect(orderOpticalAttempts(plans, '["99",null,[]]')).toEqual(orderOpticalAttempts(plans));
  });
});

describe('Memoria de la combinación por teléfono', () => {
  const inventory = { model: 'SM-A546', cameras, concurrentCameraSets: sets };
  let disposeStorage: () => void;
  beforeEach(() => {
    disposeStorage = createBrowserStorageHarness();
    localStorage.clear();
  });
  afterEach(() => disposeStorage());

  it('guarda la combinación que funcionó y la devuelve en la siguiente medición', () => {
    const signature = opticalInventorySignature(inventory);
    expect(recallOpticalPlan(signature)).toBeNull();
    const single = plans.find(p => p.requiredIds.length === 1)!;
    rememberOpticalPlan(signature, single);
    expect(orderOpticalAttempts(plans, recallOpticalPlan(signature))[0]).toBe(single);
  });

  it('no aplica lo recordado a otro teléfono ni a otro inventario', () => {
    rememberOpticalPlan(opticalInventorySignature(inventory), plans[0]);
    expect(recallOpticalPlan(opticalInventorySignature({ ...inventory, model: 'Pixel 8' }))).toBeNull();
    expect(recallOpticalPlan(opticalInventorySignature({ ...inventory, cameras: cameras.slice(0, 3) }))).toBeNull();
  });

  it('un dato guardado dañado no rompe la apertura', () => {
    localStorage.setItem('bb-optical-plan', '{no-json');
    expect(recallOpticalPlan(opticalInventorySignature(inventory))).toBeNull();
  });
});
