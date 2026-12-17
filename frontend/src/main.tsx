import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import './index.css';
import { ConfigScreen } from './screens/ConfigScreen';
import { ChooserScreen } from './screens/ChooserScreen';
import { ProjectScreen } from './screens/ProjectScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ModelKeyDialog } from './components/ModelKeyDialog';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ErrorBoundary>
        <Routes>
          <Route path="/" element={<ChooserScreen />} />
          <Route path="/config" element={<ConfigScreen />} />
          <Route path="/projects" element={<Navigate to="/" replace />} />
          <Route path="/p/:pid" element={<ProjectScreen />} />
        </Routes>
        <ModelKeyDialog />
        </ErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
