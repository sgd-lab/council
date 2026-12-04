declare module 'plotly.js-dist-min' {
  export interface PlotlyConfig {
    responsive?: boolean;
    displaylogo?: boolean;
    displayModeBar?: boolean | 'hover';
    modeBarButtonsToRemove?: string[];
  }

  export interface PlotlyStatic {
    newPlot(
      root: HTMLElement,
      data: Array<Record<string, unknown>>,
      layout?: Record<string, unknown>,
      config?: PlotlyConfig,
    ): Promise<HTMLElement>;
    react(
      root: HTMLElement,
      data: Array<Record<string, unknown>>,
      layout?: Record<string, unknown>,
      config?: PlotlyConfig,
    ): Promise<HTMLElement>;
    purge(root: HTMLElement): void;
    Plots?: {
      resize(root: HTMLElement): void;
    };
  }

  const Plotly: PlotlyStatic;
  export default Plotly;
}
