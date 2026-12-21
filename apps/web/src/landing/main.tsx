import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionProvider, Toaster, TooltipProvider } from '@pah/ui';
import '@pah/ui/styles.css';
import './landing.css';
import { Landing } from './Landing.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode><MotionProvider><TooltipProvider><Landing /><Toaster /></TooltipProvider></MotionProvider></StrictMode>,
);
