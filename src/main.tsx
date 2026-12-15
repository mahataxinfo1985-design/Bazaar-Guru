import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const mobTarget = (window as any).__BG_MOB_OAUTH_TARGET__;

if (!mobTarget && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => console.log('Service Worker registered successfully!', reg))
      .catch((err) => console.error('Service Worker registration failed:', err));
  });
}

if (!mobTarget) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
