/**
 * VITAL SIGNS ERROR BOUNDARY
 * 
 * Error Boundary especializado para signos vitales.
 * Proporciona modo degradado cuando falla el cálculo de signos vitales.
 */

import React, { Component, ReactNode } from 'react';
import { logError } from '@/utils/logger';
import { Activity, AlertTriangle, RefreshCw } from 'lucide-react';
import { COLOR } from '@/design/tokens';
import { ERROR_ICON_SIZE, errorBoundaryStyles } from './errorBoundaryStyles';

/**
 * Cálculo de signos vitales caído = ALARMA (IEC 60601-1-8): no hay métrica
 * fiable que publicar. El "Modo Degradado" (solo FC) es la salida informativa.
 * Ver mapa en `errorBoundaryStyles.ts`.
 */
const ACCENT = COLOR.danger;
const ACCENT_INFO = COLOR.info;
const S = errorBoundaryStyles(ACCENT);
const S_INFO = errorBoundaryStyles(ACCENT_INFO);

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onDegradedMode?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
}

export class VitalSignsErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
      errorInfo: null,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    logError('VitalSignsErrorBoundary', 'Vital signs error:', error);
    logError('VitalSignsErrorBoundary', 'Component stack:', errorInfo.componentStack);
  }

  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
    });
  };

  handleDegradedMode = () => {
    this.handleReset();
    if (this.props.onDegradedMode) {
      this.props.onDegradedMode();
    }
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="flex flex-col items-center justify-center p-6" style={S.container}>
          <Activity size={64} style={S.icon} />
          <h3 style={S.title}>
            Error en Signos Vitales
          </h3>
          <p style={S.body}>
            El cálculo de signos vitales ha encontrado un error.
            Puede continuar en modo degradado (solo frecuencia cardíaca).
          </p>
          <div style={S.detail}>
            {this.state.error?.message}
          </div>
          <div style={S.buttonRow}>
            <button
              type="button"
              onClick={this.handleReset}
              style={S.button}
            >
              <RefreshCw size={ERROR_ICON_SIZE} />
              Reintentar
            </button>
            {this.props.onDegradedMode && (
              <button
                type="button"
                onClick={this.handleDegradedMode}
                style={S_INFO.button}
              >
                <AlertTriangle size={ERROR_ICON_SIZE} />
                Modo Degradado
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
