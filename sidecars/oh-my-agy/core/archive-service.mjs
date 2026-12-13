import { atomicWriteJson, resolveWithin } from './store.mjs';

/**
 * Local-only auto-archive & read-only backup exporter (strictly inside $PLUGIN_DATA).
 */
export class ArchiveBackupService {
  sweepInactive(conversations, { thresholdDays = 7, pinProtect = true } = {}) {
    const days = Math.max(1, Number(thresholdDays) || 7);
    const archivedIds = [];
    for (const conv of Object.values(conversations)) {
      if (conv.archived) continue;
      if (conv.status === 'working' || conv.status === 'blocked') continue;
      if (pinProtect && conv.pinned) continue;
      if ((Number(conv.inactiveDays) || 0) >= days) {
        conv.archived = true;
        archivedIds.push(conv.id);
      }
    }
    return { archivedIds, archivedCount: archivedIds.length };
  }

  exportBackup(conversations, archiveDir, { pinProtect = true, now = new Date() } = {}) {
    const eligible = Object.values(conversations).filter(
      (c) => c.archived && !(pinProtect && c.pinned)
    );
    const dateStamp = now.toISOString().slice(0, 10);
    const filename = `archive-backup-${dateStamp}.json`;
    const filePath = resolveWithin(archiveDir, filename);

    const payload = {
      schemaVersion: 1,
      exportedAt: now.toISOString(),
      source: 'oh-my-agy-local-archive',
      sessionCount: eligible.length,
      sessions: eligible.map((c) => ({
        id: c.id,
        title: c.title,
        workspace: c.workspace,
        modelName: c.modelName,
        totalTokens: c.totalTokens,
        elapsedSec: c.elapsedSec,
        lastActivityAt: c.lastActivityAt
      }))
    };

    atomicWriteJson(filePath, payload);
    return {
      filePath,
      filename,
      sessionCount: eligible.length,
      summary: `${filename} (${eligible.length} sessions)`
    };
  }
}
