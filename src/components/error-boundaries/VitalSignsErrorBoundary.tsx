/**
 * VITAL SIGNS ERROR BOUNDARY
 * 
 * Error Boundary especializado para signos vitales.
 * Proporciona modo degradado cuando falla el cálculo de signos vitales.
 */

import React, { Component, ReactNode } from 'react';
import { Activity } from 'lucide-react';
import { ErrorPanel, errorButtonClass } from './ErrorPanel';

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
    console.error('[VitalSignsErrorBoundary] Vital signs error:', error);
    console.error('Component stack:', errorInfo.componentStack);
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
        <ErrorPanel
          tone="warning"
          icon={<Activity />}
          title="Error en Signos Vitales"
          description="El cálculo de signos vitales ha encontrado un error. Puede continuar en modo degradado (solo frecuencia cardíaca)."
          detail={this.state.error?.message}
        >
          <div className="flex gap-3">
            <button
              onClick={this.handleReset}
              className={errorButtonClass('warning', 'primary')}
            >
              Reintentar
            </button>
            {this.props.onDegradedMode && (
              <button
                onClick={this.handleDegradedMode}
                className={errorButtonClass('warning', 'secondary')}
              >
                Modo Degradado
              </button>
            )}
          </div>
        </ErrorPanel>
      );
    }

    return this.props.children;
  }
}
