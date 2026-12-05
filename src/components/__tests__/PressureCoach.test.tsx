import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PressureCoach } from '../PressureCoach';

describe('PressureCoach', () => {
  it('anuncia una sola vez el mismo estado que la guía de cámara', () => {
    const html = renderToStaticMarkup(
      <PressureCoach instruction="Buscando señal…" detail="Dejá el dedo donde está." />,
    );

    expect(html).toContain('<strong>Buscando señal…</strong>');
    expect(html).toContain('<span>Dejá el dedo donde está.</span>');
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
  });

  it('confirma la captura sin agregar una instrucción adicional', () => {
    const html = renderToStaticMarkup(<PressureCoach instruction="Capturando" detail="" />);
    expect(html).toContain('<strong>Capturando</strong>');
    expect(html).not.toContain('<span>');
  });
});
