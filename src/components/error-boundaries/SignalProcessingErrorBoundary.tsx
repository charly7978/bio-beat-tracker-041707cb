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
import { logError } from '@/utils/logger';
import { AlertTriangle, RefreshCw, Activity } from 'lucide-react';
import { COLOR } from '@/design/tokens';
import { ERROR_ICON_SIZE, errorBoundaryStyles } from './errorBoundaryStyles';

/**
 * Procesamiento de señal = ALARMA (IEC 60601-1-8): el pipeline que produce las
 * métricas está caído, así que no hay lectura fiable. El "Modo Degradado" es
 * la salida informativa (cián), no una segunda alarma.
 */
const ACCENT = COLOR.danger;
const ACCENT_INFO = COLOR.info;
const S = errorBoundaryStyles(ACCENT);
const S_INFO = errorBoundaryStyles(ACCENT_INFO);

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

    logError('SignalProcessingErrorBoundary', 'Error caught:', errorContext);
    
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
        <div className="flex flex-col items-center justify-center" style={S.container}>
          <AlertTriangle size={64} style={S.icon} />
          <h3 style={S.title}>
            Error en Procesamiento de Señal
          </h3>
          <p style={S.body}>
            El sistema de procesamiento de señal ha encontrado un error.
            Esto no afecta otras funciones de la aplicación.
          </p>
          <div style={S.detail}>
            {this.state.error?.message}
          </div>
          <div style={S.hint}>
            Intento {this.state.retryCount} de {maxRetries}
          </div>

          {this.state.isRetrying ? (
            <div style={S.spinnerWrap}>
              <RefreshCw size={ERROR_ICON_SIZE} className="animate-spin" />
              Reintentando...
            </div>
          ) : (
            <div style={S.buttonRow}>
              {canRetry && (
                <button
                  type="button"
                  onClick={this.handleRetry}
                  style={S.button}
                >
                  <RefreshCw size={ERROR_ICON_SIZE} />
                  Reintentar
                </button>
              )}
              {this.state.inDegradedMode && this.props.enableDegradedMode && (
                <button
                  type="button"
                  onClick={this.handleDegradedMode}
                  style={S_INFO.button}
                >
                  <Activity size={ERROR_ICON_SIZE} />
                  Modo Degradado
                </button>
              )}
              <button
                type="button"
                onClick={this.handleReset}
                style={S.button}
              >
                Reiniciar Manual
              </button>
            </div>
          )}
        </div>
      );
    }

    return this.props.children;
  }
}
