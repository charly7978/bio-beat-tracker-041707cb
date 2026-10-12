import React from 'react';
import { AlertOctagon } from 'lucide-react';
import { ErrorPanel, errorButtonClass } from './ErrorPanel';

/**
 * Error boundary raíz: última línea de defensa cuando falla el renderizado
 * del árbol completo (incluidos los boundaries por dominio de App.tsx).
 *
 * A partir de ahora comparte la cáscara `ErrorPanel` (antes tenía un render
 * inline con estilos crudos `#000`/`#ef4444`, ajenos al sistema de diseño y
 * sin `role="alert"`). Se conserva el comportamiento: pantalla completa y
 * recarga de la app.
 */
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

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught:', error.message);
  }

  render() {
    if (this.state.hasError) {
      return (
        <ErrorPanel
          tone="danger"
          icon={<AlertOctagon />}
          title="Error de renderizado"
          description="La aplicación ha encontrado un problema inesperado. Para volver a un estado seguro, recárgala."
          className="min-h-screen"
        >
          <button
            onClick={() => window.location.reload()}
            className={errorButtonClass('danger', 'primary')}
          >
            Recargar App
          </button>
        </ErrorPanel>
      );
    }
    return this.props.children;
  }
}
