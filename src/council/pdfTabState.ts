import type { LibraryPassageFocus } from '../components/KnowledgeVaultView';

export type PdfTabFocusMap = Record<string, LibraryPassageFocus | null>;

export interface PdfTabDescriptor {
  id: string;
  kind: string;
  title: string;
  docId?: string;
}

export function setTabFocusCitation(
  map: PdfTabFocusMap,
  tabId: string,
  focus: LibraryPassageFocus | null,
): PdfTabFocusMap {
  if (!tabId) return map;
  return {
    ...map,
    [tabId]: focus,
  };
}

export function clearTabFocusCitation(map: PdfTabFocusMap, tabId: string): PdfTabFocusMap {
  if (!tabId || !(tabId in map) || map[tabId] === null) return map;
  return {
    ...map,
    [tabId]: null,
  };
}

export function removeTabFocusCitation(map: PdfTabFocusMap, tabId: string): PdfTabFocusMap {
  if (!tabId || !(tabId in map)) return map;
  const next: PdfTabFocusMap = { ...map };
  delete next[tabId];
  return next;
}

export function removeTabFocusCitations(
  map: PdfTabFocusMap,
  tabIds: readonly string[],
): PdfTabFocusMap {
  if (tabIds.length === 0) return map;
  let changed = false;
  const next: PdfTabFocusMap = { ...map };
  for (const tabId of tabIds) {
    if (tabId in next) {
      delete next[tabId];
      changed = true;
    }
  }
  return changed ? next : map;
}

export function ensurePdfTabFocus(
  map: PdfTabFocusMap,
  tab: PdfTabDescriptor,
): PdfTabFocusMap {
  if (tab.kind !== 'pdf' || !tab.docId) return map;
  const existing = map[tab.id];
  if (existing && existing.docId === tab.docId) {
    return map;
  }
  return {
    ...map,
    [tab.id]: {
      docId: tab.docId,
      title: tab.title,
    },
  };
}

export function getActiveTabFocusCitation(
  map: PdfTabFocusMap,
  tab: PdfTabDescriptor,
): LibraryPassageFocus | null {
  const existing = map[tab.id];
  if (existing !== undefined) {
    return existing;
  }
  if (tab.kind === 'pdf' && tab.docId) {
    return {
      docId: tab.docId,
      title: tab.title,
    };
  }
  return null;
}
