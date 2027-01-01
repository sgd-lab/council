export interface ChromeTab {
  id?: number;
  url?: string;
  title?: string;
}

export interface ChromeMessageSender {
  id?: string;
  tab?: ChromeTab;
  url?: string;
}

export interface ChromeRuntimeApi {
  id?: string;
  onMessage: {
    addListener(
      callback: (
        message: unknown,
        sender: ChromeMessageSender,
        sendResponse: (response?: unknown) => void,
      ) => boolean | void,
    ): void;
  };
  sendMessage<T = unknown>(message: unknown): Promise<T>;
}

export interface ChromeTabsApi {
  query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTab[]>;
  sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>;
}

export interface ChromeScriptingApi {
  executeScript(injection: { target: { tabId: number }; files: string[] }): Promise<unknown[]>;
}

export interface ChromeStorageArea {
  get(keys?: string | string[] | Record<string, unknown>): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface ChromeExtensionApi {
  runtime: ChromeRuntimeApi;
  tabs: ChromeTabsApi;
  scripting: ChromeScriptingApi;
  storage: {
    local: ChromeStorageArea;
  };
}

export function getChromeApi(): ChromeExtensionApi | null {
  const g = globalThis as unknown as { chrome?: ChromeExtensionApi };
  return g.chrome ?? null;
}
