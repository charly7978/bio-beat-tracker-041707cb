import React from "react";
import { useSpringPress } from "@/hooks/useSpringPress";

/**
 * Botón con respuesta de muelle real (microfísica por integrador, ver
 * `useSpringPress`). El desplazamiento vive en transform/opacity del
 * compositor; React no re-renderiza por fotograma.
 */
interface Props extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  pressScale?: number;
}

const SpringButton: React.FC<Props> = ({ pressScale, children, className = "", ...rest }) => {
  const { attach, onPressStart, onPressEnd } = useSpringPress({ pressScale });
  return (
    <button
      {...rest}
      ref={attach as unknown as React.Ref<HTMLButtonElement>}
      onPointerDown={(e) => {
        onPressStart();
        rest.onPointerDown?.(e);
      }}
      onPointerUp={(e) => {
        onPressEnd();
        rest.onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        onPressEnd();
        rest.onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        onPressEnd();
        rest.onPointerCancel?.(e);
      }}
      className={`spring-press ${className}`}
    >
      {children}
    </button>
  );
};

export default SpringButton;
