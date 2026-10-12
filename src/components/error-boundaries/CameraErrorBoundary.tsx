/**
 * CAMERA ERROR BOUNDARY - OPTIMIZADO
 * 
 * Error Boundary especializado para la cámara.
 * Proporciona fallback a cámara alternativa o modo degradado.
 * 
 * Optimizaciones:
 * - Detección de permisos denegados
 * - Auto-reintento con backoff
 * - Logging estructurado
 * - Detección de tipo de error (permisos, hardware, etc.)
 */

import React, { Component, ReactNode } from 'react';
import { Camera, AlertCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { ErrorPanel, errorButtonClass } from './ErrorPanel';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onRetry?: () => void;
  onAlternativeCamera?: () => void;
  maxRetries?: number;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  errorType: 'permission' | 'hardware' | 'unknown';
  retryCount: number;
  isRetrying: boolean;
}

export class CameraErrorBoundary extends Component<Props, State> {
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      errorType: 'unknown',
      retryCount: 0,
      isRetrying: false,
    };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      error,
      errorInfo: null,
      errorType: 'unknown',
      retryCount: 0,
      isRetrying: false,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Detectar tipo de error
    let errorType: 'permission' | 'hardware' | 'unknown' = 'unknown';
    
    if (error.name === 'NotAllowedError' || error.message.includes('permission')) {
      errorType = 'permission';
    } else if (error.name === 'NotFoundError' || error.message.includes('device')) {
      errorType = 'hardware';
    }

    // Logging estructurado
    const errorContext = {
      boundary: 'CameraErrorBoundary',
      error: {
        name: error.name,
        message: error.message,
        stack: error.stack,
      },
      errorType,
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString(),
      retryCount: this.state.retryCount,
    };

    console.error('[CameraErrorBoundary] Camera error:', errorContext);

    // Enviar a servicio de monitoreo
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof window !== 'undefined' && (window as any).Sentry) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).Sentry.captureException(error, {
        tags: { boundary: 'Camera', errorType },
        extra: errorContext,
      });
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
      errorType: 'unknown',
      retryCount: 0,
      isRetrying: false,
    });
    if (this.props.onRetry) {
      this.props.onRetry();
    }
  };

  handleRetry = () => {
    const maxRetries = this.props.maxRetries || 3;
    
    if (this.state.retryCount >= maxRetries) {
      return;
    }

    this.setState({ isRetrying: true });

    const delay = 1000 * Math.pow(2, this.state.retryCount);
    
    this.retryTimer = setTimeout(() => {
      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
        retryCount: this.state.retryCount + 1,
        isRetrying: false,
      });
      
      if (this.props.onRetry) {
        this.props.onRetry();
      }
    }, delay);
  };

  handleAlternativeCamera = () => {
    this.handleReset();
    if (this.props.onAlternativeCamera) {
      this.props.onAlternativeCamera();
    }
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      const isPermissionError = this.state.errorType === 'permission';
      const isHardwareError = this.state.errorType === 'hardware';
      const maxRetries = this.props.maxRetries || 3;
      const canRetry = this.state.retryCount < maxRetries;

      return (
        <ErrorPanel
          tone="info"
          icon={isPermissionError ? <ShieldAlert /> : <Camera />}
          title={isPermissionError ? 'Permisos de Cámara Denegados' : 'Error de Cámara'}
          description={
            isPermissionError
              ? 'La aplicación necesita permisos para acceder a la cámara. Por favor, habilite los permisos en la configuración del navegador.'
              : isHardwareError
              ? 'No se detectó ninguna cámara en el dispositivo.'
              : 'No se pudo acceder a la cámara. Intente reiniciar o usar una cámara alternativa.'
          }
          detail={this.state.error?.message}
        >
          <p className="text-xs text-muted-foreground mb-4">
            Intento {this.state.retryCount} de {maxRetries}
          </p>

          {this.state.isRetrying ? (
            <div className="flex items-center gap-2 text-blue-300">
              <RefreshCw className="w-4 h-4 animate-spin" />
              Reintentando...
            </div>
          ) : (
            <div className="flex gap-3">
              {!isPermissionError && canRetry && (
                <button
                  onClick={this.handleRetry}
                  className={errorButtonClass('info', 'primary')}
                >
                  <RefreshCw className="w-4 h-4" />
                  Reintentar
                </button>
              )}
              {this.props.onAlternativeCamera && (
                <button
                  onClick={this.handleAlternativeCamera}
                  className={errorButtonClass('info', 'secondary')}
                >
                  <AlertCircle className="w-4 h-4" />
                  Cámara Alternativa
                </button>
              )}
              <button
                onClick={this.handleReset}
                className={errorButtonClass('info', 'secondary')}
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
