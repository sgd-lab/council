import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CouncilSession } from '../src/council/types';
import {
  buildOrMigrateAiGridSeedCouncil,
  buildSeedVaultForAiGrid,
} from '../server/fixtures/aiGridSeed';
import {
  loadCouncilSession,
  loadDefaultPrefs,
  saveCouncilSession,
} from '../server/workspaceStore';
import { importLegacyVaultRecords } from '../server/libraryDb';

export interface SeedDemoResult {
  councilId: string;
  session: CouncilSession;
  vaultDocumentsImported: number;
}

export function seedDemoWorkspace(): SeedDemoResult {
  const session = buildOrMigrateAiGridSeedCouncil({
    loadCouncilSession,
    saveCouncilSession,
    loadDefaultPrefs,
  });

  const demoVault = buildSeedVaultForAiGrid(session.id, {
    ocrModel: 'gemini-4-hydrogen',
    embeddingModel: 'gemini-embedding-2',
  });

  const vaultDocumentsImported = importLegacyVaultRecords(session.id, demoVault);

  return {
    councilId: session.id,
    session,
    vaultDocumentsImported,
  };
}

const isDirectCliExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectCliExecution) {
  const result = seedDemoWorkspace();
  console.log(
    `Seeded demo council "${result.councilId}" (${result.session.title}) with ${result.vaultDocumentsImported} vault document(s).`,
  );
}
