import { useEffect, useState } from 'react';
import {
  detectActiveCouncilTheme,
  resolveSwissThemeTokens,
  type SwissThemeTokens,
} from './echartsTheme';

export function useVisualTheme(): SwissThemeTokens {
  const [tokens, setTokens] = useState<SwissThemeTokens>(() => resolveSwissThemeTokens());

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => {
      setTokens(resolveSwissThemeTokens(detectActiveCouncilTheme()));
    };
    sync();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'data-theme' || m.attributeName === 'class') {
          sync();
          break;
        }
      }
    });

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });

    return () => observer.disconnect();
  }, []);

  return tokens;
}
