import { afterEach, describe, expect, it } from 'vitest';
import { usePpg3dSettings } from '../ppg3dSettings';

describe('preferencias de perspectiva del monitor', () => {
  afterEach(() => {
    localStorage.removeItem('ppg-3d-settings');
    usePpg3dSettings.setState({ intensity: 1 });
    localStorage.removeItem('ppg-3d-settings');
  });

  it('descarta la vista 2D guardada y conserva la intensidad 3D al migrar', async () => {
    localStorage.setItem('ppg-3d-settings', JSON.stringify({
      state: { enabled: false, intensity: 1.2 },
      version: 2,
    }));
    await usePpg3dSettings.persist.rehydrate();

    expect(usePpg3dSettings.getState().intensity).toBe(1.2);
    expect(usePpg3dSettings.getState()).not.toHaveProperty('enabled');
    const persisted = JSON.parse(localStorage.getItem('ppg-3d-settings')!);
    expect(persisted.version).toBe(3);
    expect(persisted.state).toEqual({ intensity: 1.2 });
  });
});
