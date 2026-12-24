import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SettingsProvider } from './settings';
import { watchForUpdates } from './update';
import './styles.css';

watchForUpdates();

createRoot(document.getElementById('root')!).render(
  // No StrictMode: in development it runs effects twice, which would send every AI request twice.
  <ErrorBoundary>
    <SettingsProvider>
      <App />
    </SettingsProvider>
  </ErrorBoundary>,
);
