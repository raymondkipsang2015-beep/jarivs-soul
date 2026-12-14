import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { FloatingOrbWindow } from './components/FloatingOrbWindow.tsx';
import { OrbCompactMenuWindow } from './components/OrbCompactMenuWindow.tsx';
import './index.css';

const params = new URLSearchParams(window.location.search);
const viewMode = params.get('view');

if (viewMode === 'orb' || viewMode === 'orb-menu') {
  document.documentElement.classList.add('orb-transparent-root');
  document.body.classList.add('orb-transparent-root');
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {viewMode === 'orb' ? (
        <FloatingOrbWindow />
      ) : viewMode === 'orb-menu' ? (
        <OrbCompactMenuWindow />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
);
