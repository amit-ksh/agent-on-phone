import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { MotionProvider, Toaster, TooltipProvider } from '@pah/ui';
import '@pah/ui/styles.css';
import './app.css';
import { queryClient } from './data/index.ts';
import { RouterProvider } from './router.tsx';
import { Gate } from './Gate.tsx';

// After a release, a tab that is still open asks for pages that are gone. Loading it again gets the new ones;
// at most once a minute, so a real fault can't go round in circles.
window.addEventListener('vite:preloadError', (e) => {
  if (Date.now() - Number(sessionStorage.getItem('reloaded')) < 60_000) return;
  sessionStorage.setItem('reloaded', String(Date.now()));
  e.preventDefault();
  location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionProvider><TooltipProvider><RouterProvider><Gate /></RouterProvider><Toaster /></TooltipProvider></MotionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
