import { logError } from '@/utils/logger';
import { COLOR, TYPE, RADIUS, SPACE, TOUCH } from '@/design/tokens';

const NotFound = () => {
  logError(
    '404 Error: User attempted to access non-existent route:',
    window.location.pathname
  );

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: SPACE.md,
        padding: SPACE.xl,
        background: COLOR.bg.css,
        color: COLOR.textPrimary.css,
        fontFamily: 'var(--font-sans)',
      }}
    >
      <h1
        style={{
          fontSize: TYPE.HERO_MID,
          fontFamily: 'var(--font-display)',
          color: COLOR.signalTrace.css,
          margin: 0,
          lineHeight: 1,
        }}
      >
        404
      </h1>
      <p style={{ fontSize: TYPE.TITLE, margin: 0 }}>Página no encontrada</p>
      <p style={{ fontSize: TYPE.BODY, color: COLOR.textSecondary.css, margin: 0, textAlign: 'center', maxWidth: 420 }}>
        La dirección que buscas no existe en la aplicación.
      </p>
      <a
        href="/"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: TOUCH.MIN,
          padding: `${SPACE.sm}px ${SPACE.lg}px`,
          marginTop: SPACE.md,
          borderRadius: RADIUS.md,
          border: `1px solid ${COLOR.borderStrong.css}`,
          color: COLOR.info.css,
          fontSize: TYPE.LABEL,
          fontFamily: 'var(--font-display)',
          textDecoration: 'none',
        }}
      >
        Volver al inicio
      </a>
    </div>
  );
};

export default NotFound;
