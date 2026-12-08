import { memo } from 'react';
import { Heart } from 'lucide-react';

interface PulseIndicatorProps {
  showPulse: boolean;
}

function PulseIndicatorImpl({ showPulse }: PulseIndicatorProps) {
  if (!showPulse) return null;

  return <span className="monitor-beat-event" aria-hidden="true"><Heart size={12}/><span>LATIDO</span></span>;
}

export const PulseIndicator = memo(PulseIndicatorImpl);
