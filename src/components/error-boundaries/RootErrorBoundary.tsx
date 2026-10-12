import { logError } from '@/utils/logger';
import React from 'react';
import { COLOR, TYPE, RADIUS, SPACE, TOUCH } from '@/design/tokens';
import { errorBoundaryStyles } from './errorBoundaryStyles';

interface RootErrorBoundaryProps {
  children: React.ReactNode;
}

interface RootErrorBoundaryState {
  hasError: boolean;
}

/**
 * Última red de seguridad: si el árbol entero cayó, ni los componentes
 * médicos ni nada por encima de este boundary se puede usar para pintar el
 * fallback. Por eso aquí solo entran tokens (ver `errorBoundaryStyles.ts`).
 */
const S = errorBoundaryStyles(COLOR.danger);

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
          justifyContent: 'center', minHeight: '100vh', background: COLOR.bg.css,
          color: COLOR.textPrimary.css,
          fontFamily: 'var(--font-sans)', gap: SPACE.lg,
          padding: SPACE.xl
        }}>
          <p style={{ fontSize: TYPE.TITLE, margin: 0 }}>Error de renderizado</p>
          <p style={{ ...S.body, margin: 0 }}>
            La aplicación no pudo mostrarse. Recargar recupera la sesión de medición
            si el fallo fue transitorio.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{ ...S.button, minHeight: TOUCH.COMFORTABLE, borderRadius: RADIUS.md }}
          >
            Recargar App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
