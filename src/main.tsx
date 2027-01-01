import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App.tsx';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import {
  CouncilToastViewport,
  ToastProvider,
  TooltipProvider,
} from './components/ui';
import { initializeThemeRuntime } from './theme/themePalette';
import './index.css';

// Synchronously hydrate canonical theme CSS variables before first paint
initializeThemeRuntime();

// Pause off-screen/background animations automatically via --visible-animation-state
if (typeof document !== 'undefined') {
  const syncVisibilityAnimationState = () => {
    document.documentElement.style.setProperty(
      '--visible-animation-state',
      document.visibilityState === 'hidden' ? 'paused' : 'running',
    );
  };
  syncVisibilityAnimationState();
  document.addEventListener('visibilitychange', syncVisibilityAnimationState);
}

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <TooltipProvider delay={320} closeDelay={80}>
      <ToastProvider>
        <AppErrorBoundary>
          <App />
        </AppErrorBoundary>
        <CouncilToastViewport />
      </ToastProvider>
    </TooltipProvider>
  </MotionConfig>,
);
