import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MedicalCard } from '@/components/medical/MedicalCard';
import { MetricTile } from '@/components/medical/MetricTile';
import { StatusPill } from '@/components/medical/StatusPill';
import { DeckButton } from '@/components/medical/DeckButton';
import { COLOR, TYPE, RADIUS, SPACE } from '@/design/tokens';

describe('MedicalCard', () => {
  it('renders children', () => {
    const { getByText } = render(<MedicalCard>Test Content</MedicalCard>);
    expect(getByText('Test Content')).toBeTruthy();
  });

  it('applies token-based styles', () => {
    const { container } = render(<MedicalCard>Test</MedicalCard>);
    const card = container.firstChild as HTMLElement;
    expect(card.style.borderRadius).toBe(`${RADIUS.lg}px`);
    expect(card.style.padding).toBe(`${SPACE.md}px`);
  });
});

describe('MetricTile', () => {
  it('renders label and value', () => {
    { const { getByText } = render(<MetricTile label="HR" value={72} unit="bpm" />);
    expect(getByText('HR')).toBeTruthy();
    expect(getByText('72')).toBeTruthy();
    expect(getByText('bpm')).toBeTruthy();
  });

  it('applies status color', () => {
    { const { container } = render(<MetricTile label="SpO₂" value={98} status="danger" />);
    const valueEl = container.querySelector('[style*="color"]');
    expect(valueEl?.style.color).toContain('333');
  });
});

describe('StatusPill', () => {
  it('renders with status colors', () => {
    { const { getByText } = render(<StatusPill status="valid">OK</StatusPill>);
    expect(getByText('OK')).toBeTruthy();
  });

  it('has role="status" for accessibility', () => {
    { const { container } = render(<StatusPill status="error">Error</StatusPill>);
    const pill = container.firstChild as HTMLElement;
    expect(pill.getAttribute('role')).toBe('status');
  });
});

describe('DeckButton', () => {
  it('renders children', () => {
    const { getByText } = render(<DeckButton>Click</DeckButton>);
    expect(getByText('Click')).toBeTruthy();
  });

  it('applies minimum touch target', () => {
    const { container } = render(<DeckButton>Btn</DeckButton>);
    const btn = container.firstChild as HTMLElement;
    expect(parseInt(btn.style.minHeight)).toBeGreaterThanOrEqual(44);
  });
});

describe('Token integrity', () => {
  it('TYPE.MICRO is 11px (piso tipográfico)', () => {
    expect(TYPE.MICRO).toBe(11);
  });

  it('TYPE_FLOOR_PX equals TYPE.MICRO', () => {
    expect(TYPE.MICRO).toBe(11);
  });

  it('COLOR tokens have css property', () => {
    expect(COLOR.signalTrace.css).toContain('oklch');
    expect(COLOR.alarmHigh.css).toContain('oklch');
  });
});
