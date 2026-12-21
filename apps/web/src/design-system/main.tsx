import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionProvider, Toaster, TooltipProvider } from '@pah/ui';
import '@pah/ui/styles.css';
import './ds.css';
import { DesignSystem } from './DesignSystem.tsx';

createRoot(document.getElementById('root')!).render(
  <StrictMode><MotionProvider><TooltipProvider><DesignSystem /><Toaster /></TooltipProvider></MotionProvider></StrictMode>,
);
