import { createRoot } from 'react-dom/client'
import App from './App.tsx'
// Las fuentes van primero: el resto de la hoja tipográfica depende de que
// existan, y `font-display: swap` hace que el texto pinte de inmediato con la
// familia de sistema mientras se descarga el `.woff2` desde el propio paquete
// (sin red, sin CDN).
import './design/fonts.css'
import './index.css'

createRoot(document.getElementById("root")!).render(<App />);
