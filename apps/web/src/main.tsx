import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
// Nunito Sans (tipografía de textos del manual de marca), empaquetada con la app: funciona sin internet.
import '@fontsource-variable/nunito-sans';
import './styles/theme.css';
import './styles/app.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
