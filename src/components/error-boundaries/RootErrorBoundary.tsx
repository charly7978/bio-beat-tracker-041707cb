import { logError } from '@/utils/logger';
import React from 'react';
import { COLOR } from '@/design/tokens';

interface RootErrorBoundaryProps {
  children: React.ReactNode;
}

interface RootErrorBoundaryState {
  hasError: boolean;
}

export class RootErrorBoundary extends React.Component<RootErrorBoundaryProps, RootErrorBoundaryState> {
  constructor(props: RootErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    logError('RootErrorBoundary', 'caught:', error.message, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', height: '100vh', background: COLOR.bg.hex, color: COLOR.textPrimary.hex,
          fontFamily: 'system-ui', gap: '16px'
        }}>
          <p style={{ fontSize: '18px' }}>Error de renderizado</p>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '12px 24px', background: COLOR.danger.hex, color: COLOR.textPrimary.hex,
              border: 'none', borderRadius: '8px', fontSize: '16px', cursor: 'pointer'
            }}
          >
            Recargar App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
