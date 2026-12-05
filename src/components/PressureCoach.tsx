interface PressureCoachProps {
  instruction: string;
  detail: string;
}

/** Alternativa accesible al texto de colocación dibujado en la cámara. */
export function PressureCoach({ instruction, detail }: PressureCoachProps) {
  return (
    <div className="monitor-feedback-copy" role="status" aria-live="polite" aria-atomic="true">
      <strong>{instruction}</strong>
      {detail && <span>{detail}</span>}
    </div>
  );
}
