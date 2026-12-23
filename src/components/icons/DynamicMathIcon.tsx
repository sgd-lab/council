import React, { memo } from 'react';
import {
  MathCalculatorIcon,
  MathFunctionIcon,
  MathIntegralIcon,
  MathPiIcon,
  MathRootIcon,
  type CouncilIconProps,
} from './CouncilIcons';

export interface DynamicMathIconProps extends CouncilIconProps {
  /** Optional LaTeX or plain-text equation used to select the context-matched math icon. */
  expression?: string | null;
}

/**
 * DynamicMathIcon (S15-A / S15-C / S15-F / S15-I / S15-J)
 * Selects the matching mathematical glyph dynamically based on the active equation:
 * - Functions / derivatives (f(x), g(x), d/dx) -> S15-A f(x)
 * - Integrals (\int, ∫) -> S15-I Integral
 * - Constants / trig (\pi, sin, cos, θ) -> S15-C Pi
 * - Statistical / numeric (\sum, %, mean, variance) -> S15-F Calculator
 * - Simple algebra / roots / default -> S15-J Square Root / Math
 */
export const DynamicMathIcon = memo(function DynamicMathIcon({
  expression,
  className = 'w-4 h-4',
  size,
  ...props
}: DynamicMathIconProps) {
  const expr = (expression ?? '').trim();

  if (expr) {
    if (/(\\int|∫|dx\b|dt\b)/i.test(expr)) {
      return <MathIntegralIcon className={className} size={size} {...props} />;
    }
    if (/(f\s*\(|g\s*\(|h\s*\(|\\frac\{d|\\partial|=>|->)/i.test(expr)) {
      return <MathFunctionIcon className={className} size={size} {...props} />;
    }
    if (/(\\pi|π|\\sin|\\cos|\\tan|\\theta|θ)/i.test(expr)) {
      return <MathPiIcon className={className} size={size} {...props} />;
    }
    if (/(\\sum|\\prod|\\bar|\\mu|\\sigma|%|p\s*<|SD\b|CI\b)/i.test(expr)) {
      return <MathCalculatorIcon className={className} size={size} {...props} />;
    }
    if (/(\\sqrt|√|\^|=|\+|-|\*|\/)/i.test(expr)) {
      return <MathRootIcon className={className} size={size} {...props} />;
    }
  }

  return <MathFunctionIcon className={className} size={size} {...props} />;
});
