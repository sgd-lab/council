import { listLibraryDocuments } from '../libraryDb';
import { listCouncilSummaries } from '../workspaceStore';
import type { McpResourceHandler } from './protocol';

export const COUNCIL_LIBRARY_DOCUMENTS_URI = 'council://library/documents' as const;
export const COUNCIL_SESSIONS_URI = 'council://councils/sessions' as const;

export function createCouncilMcpResources(): McpResourceHandler[] {
  const libraryDocumentsResource: McpResourceHandler = {
    definition: {
      uri: COUNCIL_LIBRARY_DOCUMENTS_URI,
      name: 'Council Library Documents',
      description: 'Read-only index of all documents stored in the local Council SQLite library.',
      mimeType: 'application/json',
    },
    read: async () => {
      const documents = listLibraryDocuments({});
      const payload = {
        uri: COUNCIL_LIBRARY_DOCUMENTS_URI,
        totalCount: documents.length,
        documents,
      };
      return {
        contents: [
          {
            uri: COUNCIL_LIBRARY_DOCUMENTS_URI,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  };

  const councilSessionsResource: McpResourceHandler = {
    definition: {
      uri: COUNCIL_SESSIONS_URI,
      name: 'Council Research Sessions',
      description: 'Read-only list of all saved Council research sessions and summary telemetry.',
      mimeType: 'application/json',
    },
    read: async () => {
      const sessions = listCouncilSummaries();
      const payload = {
        uri: COUNCIL_SESSIONS_URI,
        totalCount: sessions.length,
        sessions,
      };
      return {
        contents: [
          {
            uri: COUNCIL_SESSIONS_URI,
            mimeType: 'application/json',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  };

  return [libraryDocumentsResource, councilSessionsResource];
}
