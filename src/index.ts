/**
 * Entrada de la biblioteca de diseño: lo que reciben los proyectos que la adjuntan.
 * Solo reexporta componentes de interfaz reutilizables; la app de medición no se exporta.
 */
export { Button, type ButtonProps } from './components/ui/button';
export {
  Toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from './components/ui/toast';
export { cn } from './lib/utils';
