import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { COLOR, RADIUS, SPACE, TYPE, SHADOW, Z } from '@/design/tokens';
import { useFocusTrap } from '@/hooks/useFocusTrap';

export interface MedicalModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
  /** Capa de apilado. Por defecto Z.modal; el disclaimer usa Z.boot + 10. */
  zIndex?: number;
}

export function MedicalModal({ open, onClose, title, children, maxWidth = '28rem', zIndex = Z.modal }: MedicalModalProps) {
  const { setRef } = useFocusTrap<HTMLDivElement>(open, onClose);

  useEffect(() => {
    if (!open) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{
        zIndex,
        background: 'rgba(0, 0, 0, 0.85)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={setRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        tabIndex={-1}
        style={{
          background: `color-mix(in oklch, ${COLOR.surface.css} 95%, transparent)`,
          border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
          borderRadius: RADIUS.lg,
          boxShadow: SHADOW.xl,
          maxWidth,
          width: '92%',
          maxHeight: '85vh',
          overflowY: 'auto',
          padding: SPACE.lg,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: SPACE.md,
            paddingBottom: SPACE.sm,
            borderBottom: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
          }}
        >
          <h2
            id="modal-title"
            style={{
              fontSize: TYPE.TITLE,
              fontFamily: 'var(--font-display)',
              fontWeight: 700,
              color: COLOR.textPrimary.css,
              margin: 0,
            }}
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar diálogo"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 36,
              height: 36,
              borderRadius: RADIUS.sm,
              background: 'transparent',
              border: 'none',
              color: COLOR.textDim.css,
              cursor: 'pointer',
            }}
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
