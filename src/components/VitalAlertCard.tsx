import { Brain, TriangleAlert } from 'lucide-react';
import type { LiveVitalAlert } from '@/lib/measurement/liveVitalAlerts';

interface VitalAlertCardProps {
  alert: LiveVitalAlert;
  advice: string | null;
  isAnalyzing: boolean;
}

function formatReading(reading: LiveVitalAlert['readings'][number]): string {
  if (typeof reading.value === 'number') return `${Math.round(reading.value)} ${reading.unit}`;
  return `${Math.round(reading.value.systolic)}/${Math.round(reading.value.diastolic)} ${reading.unit}`;
}

export function VitalAlertCard({ alert, advice, isAnalyzing }: VitalAlertCardProps) {
  const urgent = alert.level === 'URGENT_MEDICAL_EVALUATION' || alert.level === 'EMERGENCY_SERVICES';
  return (
    <div className="monitor-vital-alert" role="alert" aria-live="assertive" aria-atomic="true">
      <div className="monitor-vital-alert-heading">
        <TriangleAlert size={17} aria-hidden="true" />
        <strong>{alert.title}</strong>
        {advice && <span className="monitor-vital-alert-ai"><Brain size={12} aria-hidden="true" />IA</span>}
      </div>
      <div className="monitor-vital-alert-readings" aria-label="Valores que originaron la alerta">
        {alert.readings.map(reading => (
          <span key={reading.id}><b>{reading.label}</b> {formatReading(reading)}</span>
        ))}
      </div>
      <p>{advice ?? alert.message}</p>
      <span className="sr-only">{isAnalyzing ? 'Consultando consejo de inteligencia artificial' : ''}</span>
    </div>
  );
}
