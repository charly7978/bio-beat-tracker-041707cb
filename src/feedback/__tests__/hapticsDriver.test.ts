import { describe, expect, it, vi } from 'vitest';
import { createHapticsDriver, type HapticsApi } from '../hapticsDriver';
import { HAPTIC, type HapticSignature } from '../hapticLanguage';

/**
 * Estos tests comprueban la traducción entre dos APIs que NO son
 * intercambiables: `navigator.vibrate` (solo on/off en ms) y
 * `Haptics.impact/notification` (amplitud real). El fallo que se corrige aquí
 * fue que el hub solo conocía la primera, que no es fiable en WebView.
 */

/** Doble del plugin nativo: registra llamadas y resuelve al instante. */
function nativeSpy() {
  const impact = vi.fn(() => Promise.resolve());
  const notification = vi.fn(() => Promise.resolve());
  const api: HapticsApi = { impact, notification } as unknown as HapticsApi;
  return { api, impact, notification };
}

const ALL: HapticSignature[] = Object.keys(HAPTIC) as HapticSignature[];

describe('hapticsDriver — elección de backend', () => {
  it('en nativo usa el puente de Capacitor, NO navigator.vibrate', () => {
    // Este es EL test del bug reportado: en Android el camino anterior
    // (solo navigator.vibrate) no vibraba.
    const { api, impact, notification } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api, vibrate: vi.fn() });
    expect(driver.backend).toBe('native');
    driver.play('commit');
    // Un impacto happened, y el patrón temporal NO se usó.
    expect(impact).toHaveBeenCalledTimes(1);
    expect(notification).not.toHaveBeenCalled();
  });

  it('en web usa navigator.vibrate con el patrón del vocabulario', () => {
    const vibrate = vi.fn(() => true);
    const driver = createHapticsDriver({ native: false, vibrate });
    expect(driver.backend).toBe('web');
    driver.play('tap');
    // El patrón sale de HAPTIC, no de un literal en el driver.
    expect(vibrate).toHaveBeenCalledWith([...HAPTIC.tap.pattern]);
  });

  it('sin ninguna de las dos APIs degrada a none con motivo explícito', () => {
    const driver = createHapticsDriver({ native: false, vibrate: null });
    expect(driver.backend).toBe('none');
    expect(driver.lastError).toContain('navigator.vibrate');
    // Y play() no lanza: la ausencia de háptica no es un error de la app.
    expect(() => driver.play('tap')).not.toThrow();
  });

  it('en nativo sin bridge también degrada a none', () => {
    const driver = createHapticsDriver({ native: true, api: null });
    expect(driver.backend).toBe('none');
    expect(driver.lastError).toContain('bridge');
  });
});

describe('hapticsDriver — el pulso por latido usa la vía correcta', () => {
  it('un latido emite un impacto ligero en nativo', () => {
    const { api, impact } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api });
    driver.play('tap');
    expect(impact).toHaveBeenCalledTimes(1);
    // El latido es un impacto LIGERO: el pulso se repite 60 veces, y un impacto
    // medium en cada latido satura el actuador y resulta molesto.
    const style = (impact.mock.calls[0][0] as { style: string }).style;
    expect(String(style).toLowerCase()).toContain('light');
  });

  it('la arritmia usa notification, no impact', () => {
    // `Haptics.notification` es la única vía con semántica de "alerta": usa el
    // feedback de notificación del sistema, no un impacto más fuerte.
    const { api, impact, notification } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api });
    driver.play('arrhythmia');
    expect(notification).toHaveBeenCalledTimes(1);
    expect(impact).not.toHaveBeenCalled();
  });
});


describe('hapticsDriver — robustez en el hot path', () => {
  it('play() es síncrono: no retorna Promise ni encadena microtareas', () => {
    // `onBeat()` corre a 60 Hz. Si `play` fuera await-able, el hot path
    // acumularía microtareas pendientes sin límite.
    const { api } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api });
    const result: unknown = driver.play('tap');
    expect(result).toBeUndefined();
  });

  it('un rechazo del plugin NO se propaga y queda registrado', () => {
    // Un rechazo sin capturar en el hot path es un unhandledrejection
    // silencioso por frame. Se registra en lastError para diagnóstico.
    const failing: HapticsApi = {
      impact: () => Promise.reject(new Error('sin permiso')),
      notification: () => Promise.reject(new Error('sin permiso')),
    } as unknown as HapticsApi;
    const driver = createHapticsDriver({ native: true, api: failing });
    expect(() => driver.play('tap')).not.toThrow();
    return Promise.resolve().then(() => {
      expect(driver.lastError).toContain('sin permiso');
    });
  });

  it('todas las firmas producen una llamada nativa', () => {
    // Si mañana se añade una firma sin mapear, caería en 'light' por defecto y
    // perdería semántica sin que nada lo advierta.
    const { api, impact, notification } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api });
    for (const sig of ALL) driver.play(sig);
    expect(impact.mock.calls.length + notification.mock.calls.length).toBe(ALL.length);
  });

  it('cancel() en web llama a vibrate(0) para cortar el patrón', () => {
    const vibrate = vi.fn(() => true);
    const driver = createHapticsDriver({ native: false, vibrate });
    driver.cancel();
    expect(vibrate).toHaveBeenCalledWith(0);
  });

  it('cancel() en nativo no lanza (no hay equivalente público)', () => {
    const { api } = nativeSpy();
    const driver = createHapticsDriver({ native: true, api });
    expect(() => driver.cancel()).not.toThrow();
  });
});
