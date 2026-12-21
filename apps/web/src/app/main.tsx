import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { MotionProvider, Toaster, TooltipProvider } from '@pah/ui';
import '@pah/ui/styles.css';
import './app.css';
import { queryClient } from './data/index.ts';
import { RouterProvider } from './router.tsx';
import { Shell } from './Shell.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionProvider><TooltipProvider><RouterProvider><Shell /></RouterProvider><Toaster /></TooltipProvider></MotionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
