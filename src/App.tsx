import React from "react";
import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { Toast, ToastClose, ToastDescription, ToastProvider, ToastTitle, ToastViewport } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import {
  SignalProcessingErrorBoundary,
  CameraErrorBoundary,
  VitalSignsErrorBoundary,
  NetworkErrorBoundary,
} from "@/components/error-boundaries";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import ResetPassword from "./pages/ResetPassword";
import ConfirmEmail from "./pages/ConfirmEmail";
import { AuthEmailReturn } from "@/components/AuthEmailReturn";

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("ErrorBoundary caught:", error.message);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', height: '100vh', background: '#000', color: '#fff',
          fontFamily: 'system-ui', gap: '16px'
        }}>
          <p style={{ fontSize: '18px' }}>Error de renderizado</p>
          <button
            onClick={() => window.location.reload()}
            style={{
              padding: '12px 24px', background: '#ef4444', color: '#fff',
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

function ToastMessages() {
  const { toasts } = useToast();
  return (
    <>
      {toasts.map(({ id, title, description, action, ...props }) => (
        <Toast key={id} {...props}>
          <div className="grid gap-1">
            {title && <ToastTitle>{title}</ToastTitle>}
            {description && <ToastDescription>{description}</ToastDescription>}
          </div>
          {action}
          <ToastClose aria-label="Cerrar aviso" />
        </Toast>
      ))}
      <ToastViewport />
    </>
  );
}

const App = () => {
  return (
    <ErrorBoundary>
      <NetworkErrorBoundary>
        <ToastProvider>
          <Router>
            <AuthEmailReturn />
            <Routes>
              <Route 
                path="/" 
                element={
                  <SignalProcessingErrorBoundary>
                    <CameraErrorBoundary>
                      <VitalSignsErrorBoundary>
                        <Index />
                      </VitalSignsErrorBoundary>
                    </CameraErrorBoundary>
                  </SignalProcessingErrorBoundary>
                } 
              />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/auth/confirm" element={<ConfirmEmail />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Router>
          <ToastMessages />
        </ToastProvider>
      </NetworkErrorBoundary>
    </ErrorBoundary>
  );
};

export default App;
