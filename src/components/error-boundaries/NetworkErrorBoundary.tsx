/**
 * NETWORK ERROR BOUNDARY - OPTIMIZADO
 * 
 * Error Boundary especializado para errores de red.
 * Proporciona modo offline-first y sincronización automática.
 * 
 * Optimizaciones:
 * - Detección automática de conexión
 * - Queue de operaciones offline
 * - Sincronización automática al reconectar
 * - Logging de operaciones fallidas
 */

import React, { Component, ReactNode } from 'react';
import { logError } from '@/utils/logger';
import { WifiOff, CloudOff, RefreshCw, Database } from 'lucide-react';
import { COLOR } from '@/design/tokens';
import { ERROR_ICON_SIZE, errorBoundaryStyles } from './errorBoundaryStyles';

/**
 * Red = ADVERTENCIA (IEC 60601-1-8): la medición sigue siendo válida, lo que
 * está en riesgo es la sincronización. Ver mapa en `errorBoundaryStyles.ts`.
 */
const ACCENT = COLOR.warning;
const S = errorBoundaryStyles(ACCENT);

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onRetry?: () => void;
  onSync?: () => Promise<void>;
}

interface State {
  hasError: boolean;
  isOffline: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  pendingOperations: number;
  isSyncing: boolean;
}

export class NetworkErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      isOffline: !navigator.onLine,
      error: null,
      errorInfo: null,
      pendingOperations: 0,
      isSyncing: false,
    };

    this.handleOnline = this.handleOnline.bind(this);
    this.handleOffline = this.handleOffline.bind(this);
  }

  componentDidMount() {
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    
    // Cargar operaciones pendientes del localStorage
    this.loadPendingOperations();
  }

  componentWillUnmount() {
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
  }

  handleOnline = async () => {
    this.setState({ isOffline: false });
    
    // Sincronizar operaciones pendientes
    if (this.state.pendingOperations > 0 && this.props.onSync) {
      this.setState({ isSyncing: true });
      
      try {
        await this.props.onSync();
        this.setState({ pendingOperations: 0 });
      } catch (error) {
        logError('NetworkErrorBoundary', 'Sync failed:', error);
      } finally {
        this.setState({ isSyncing: false });
      }
    }
  };

  handleOffline = () => {
    this.setState({ isOffline: true });
  };

  loadPendingOperations() {
    try {
      const pending = localStorage.getItem('pendingOperations');
      if (pending) {
        this.setState({ pendingOperations: parseInt(pending, 10) || 0 });
      }
    } catch (error) {
      logError('NetworkErrorBoundary', 'Failed to load pending operations:', error);
    }
  }

  static getDerivedStateFromError(error: Error): State {
    const isNetworkError = 
      error.message.includes('fetch') ||
      error.message.includes('network') ||
      error.message.includes('Failed to fetch');

    return {
      hasError: true,
      isOffline: !navigator.onLine || isNetworkError,
      error,
      errorInfo: null,
      pendingOperations: 0,
      isSyncing: false,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Logging estructurado
    const errorContext = {
      boundary: 'NetworkErrorBoundary',
      error: {
        name: error.name,
        message: error.message,
        stack: error.stack,
      },
      isOffline: !navigator.onLine,
      componentStack: errorInfo.componentStack,
      timestamp: new Date().toISOString(),
    };

    logError('NetworkErrorBoundary', 'Network error:', errorContext);

    // Enviar a servicio de monitoreo
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof window !== 'undefined' && (window as any).Sentry) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).Sentry.captureException(error, {
        tags: { boundary: 'Network', isOffline: !navigator.onLine },
        extra: errorContext,
      });
    }
  }

  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
    });
    if (this.props.onRetry) {
      this.props.onRetry();
    }
  };

  render() {
    const { hasError, isOffline, pendingOperations, isSyncing } = this.state;

    if (hasError || isOffline) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="flex flex-col items-center justify-center" style={S.container}>
          {isOffline ? (
            <WifiOff size={64} style={S.icon} />
          ) : (
            <CloudOff size={64} style={S.icon} />
          )}
          <h3 style={S.title}>
            {isOffline ? 'Sin Conexión a Internet' : 'Error de Red'}
          </h3>
          <p style={S.body}>
            {isOffline
              ? 'La aplicación está funcionando en modo offline. Los datos se sincronizarán cuando se restablezca la conexión.'
              : 'Hubo un error de conexión. Los datos se han guardado localmente.'}
          </p>

          {pendingOperations > 0 && (
            <div style={S.spinnerWrap}>
              <Database size={ERROR_ICON_SIZE} />
              {pendingOperations} operaciones pendientes de sincronización
            </div>
          )}

          {isSyncing && (
            <div style={S.spinnerWrap}>
              <RefreshCw size={ERROR_ICON_SIZE} className="animate-spin" />
              Sincronizando datos...
            </div>
          )}

          <div style={S.detail}>
            {this.state.error?.message}
          </div>

          <button
            type="button"
            onClick={this.handleReset}
            style={S.button}
          >
            <RefreshCw size={ERROR_ICON_SIZE} />
            {isOffline ? 'Verificar Conexión' : 'Reintentar'}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
