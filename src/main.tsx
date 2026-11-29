import { createRoot } from 'react-dom/client';
import './index.css';

const container = document.getElementById('root');
if (container) {
  import('./App').then(({ default: App }) => {
    createRoot(container).render(<App />);
  }).catch((error: unknown) => {
    console.error('Bio Beat: error al iniciar', error);
    const message = container.querySelector('[role="status"]');
    if (message) message.textContent = 'Bio Beat no pudo iniciar.';
  });
}
