/**
 * SIGNAL PROCESSING ERROR BOUNDARY - OPTIMIZADO
 * 
 * Error Boundary especializado para el procesamiento de señal.
 * Proporciona recuperación granular para errores de DSP sin afectar
 * el resto de la aplicación.
 * 
 * Optimizaciones:
 * - Logging estructurado con contexto
 * - Auto-reintento con backoff exponencial
 * - Métricas de error para monitoreo
 * - Fallback a modo degradado
 */

import React, { Component, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Activity } from 'lucide-react';
import { ErrorPanel, errorButtonClass } from './ErrorPanel';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
  maxRetries?: number;
  retryDelay?: number;
  enableDegradedMode?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  retryCount: number;
  isRetrying: boolean;
  inDegradedMode: boolean;
}

export class SignalProcessingErrorBoundary extends Component<Props, State> {
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      retryCount: 0,
      isRetrying: false,
      inDegradedMode: false,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
      errorInfo: null,
      retryCount: 0,
      isRetrying: false,
      inDegradedMode: false,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Logging estructurado
    const errorContext = {
      boundary: 'SignalProcessingErrorBoundary',
      error: {
        name: error.name,
        message: error.message,
        stack: error.stack,
      },
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString(),
      retryCount: this.state.retryCount,
    };

    console.error('[SignalProcessingErrorBoundary] Error caught:', errorContext);
    
    // Enviar a servicio de monitoreo (ej: Sentry)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof window !== 'undefined' && (window as any).Sentry) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).Sentry.captureException(error, {
        tags: { boundary: 'SignalProcessing' },
        extra: errorContext,
      });
    }
    
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }
  }

  componentWillUnmount() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }
  }

  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      retryCount: 0,
      isRetrying: false,
      inDegradedMode: false,
    });
  };

  handleRetry = () => {
    const maxRetries = this.props.maxRetries || 3;
    
    if (this.state.retryCount >= maxRetries) {
      // Excedido el máximo de reintentos, ofrecer modo degradado
      this.setState({ inDegradedMode: true });
      return;
    }

    this.setState({ isRetrying: true });

    // Backoff exponencial
    const delay = (this.props.retryDelay || 1000) * Math.pow(2, this.state.retryCount);
    
    this.retryTimer = setTimeout(() => {
      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
        retryCount: this.state.retryCount + 1,
        isRetrying: false,
      });
    }, delay);
  };

  handleDegradedMode = () => {
    if (this.props.enableDegradedMode) {
      this.props.enableDegradedMode();
    }
    this.handleReset();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const maxRetries = this.props.maxRetries || 3;
      const canRetry = this.state.retryCount < maxRetries;

      return (
        <ErrorPanel
          tone="danger"
          icon={<AlertTriangle />}
          title="Error en Procesamiento de Señal"
          description="El sistema de procesamiento de señal ha encontrado un error. Esto no afecta otras funciones de la aplicación."
          detail={this.state.error?.message}
        >
          <p className="text-xs text-muted-foreground mb-4">
            Intento {this.state.retryCount} de {maxRetries}
          </p>

          {this.state.isRetrying ? (
            <div className="flex items-center gap-2 text-red-300">
              <RefreshCw className="w-4 h-4 animate-spin" />
              Reintentando...
            </div>
          ) : (
            <div className="flex gap-3">
              {canRetry && (
                <button
                  onClick={this.handleRetry}
                  className={errorButtonClass('danger', 'primary')}
                >
                  <RefreshCw className="w-4 h-4" />
                  Reintentar
                </button>
              )}
              {this.state.inDegradedMode && this.props.enableDegradedMode && (
                <button
                  onClick={this.handleDegradedMode}
                  className={errorButtonClass('warning', 'primary')}
                >
                  <Activity className="w-4 h-4" />
                  Modo Degradado
                </button>
              )}
              <button
                onClick={this.handleReset}
                className={errorButtonClass('danger', 'secondary')}
              >
                Reiniciar Manual
              </button>
            </div>
          )}
        </ErrorPanel>
      );
    }

    return this.props.children;
  }
}
