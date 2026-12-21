import { Directory, File, FileMode } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';

import { createBackup } from '@/db/backup';
import { getSettings, setSetting } from '@/db/settings';

/**
 * Automatic backups into a folder the user picks (Android's folder picker, so it can be a
 * synced folder such as Nextcloud or Syncthing). Runs when Pod Wizard opens or goes to the
 * background, once a day or week; keeps the newest few and removes older ones.
 */

/** How many automatic backups are kept in the folder. */
export const BACKUPS_KEPT = 7;
const PREFIX = 'podwizard-backup-';
/** Backups made before the app was renamed; they count toward the limit and are tidied too. */
const OLD_PREFIX = 'caster-backup-';
const BACKUP_FILE_RE = /((?:podwizard|caster)-backup-[^/:\\]*\.json)$/;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Extracts the plain backup filename from an `expo-file-system` name or SAF `content://` URI. */
export function extractBackupName(nameOrUri: string): string {
  let decoded = nameOrUri;
  try {
    decoded = decodeURIComponent(nameOrUri);
  } catch {
    // Keep raw string if percent-encoding is malformed.
  }
  const trimmed = decoded.replace(/\/+$/, '');
  const match = trimmed.match(BACKUP_FILE_RE);
  if (match) return match[1];
  return trimmed.split(/[/:\\]/).pop() ?? trimmed;
}

function fileBackupName(file: File): string {
  const fromName = typeof file.name === 'string' ? extractBackupName(file.name) : '';
  if (fromName.startsWith(PREFIX) || fromName.startsWith(OLD_PREFIX)) return fromName;
  return typeof file.uri === 'string' ? extractBackupName(file.uri) : fromName;
}

export function isBackupDue(
  every: 'off' | 'daily' | 'weekly',
  lastAt: number | null,
  now = Date.now(),
): boolean {
  if (every === 'off') return false;
  if (!lastAt) return true;
  // A little early is fine: "daily" shouldn't slip by an hour each day.
  return now - lastAt >= (every === 'daily' ? DAY_MS : 7 * DAY_MS) - 2 * 60 * 60 * 1000;
}

/** Of the files in the backup folder, the automatic backups to remove (oldest beyond the limit). */
export function backupsToRemove(names: string[], keep = BACKUPS_KEPT): string[] {
  return names
    .map(extractBackupName)
    .filter((n) => (n.startsWith(PREFIX) || n.startsWith(OLD_PREFIX)) && n.endsWith('.json'))
    .sort()
    .reverse()
    .slice(keep);
}

/** Opens Android's folder picker; saves the choice. Returns false if the user cancels. */
export async function chooseBackupFolder(db: SQLiteDatabase): Promise<boolean> {
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch {
    return false;
  }
  await setSetting(db, 'autoBackupFolder', folder.uri);
  await setSetting(db, 'autoBackupFolderName', folderName(folder.uri));
  await setSetting(db, 'autoBackupError', null);
  return true;
}

/** A readable name for a picked folder ("Nextcloud/Pod Wizard" rather than a content:// address). */
export function folderName(uri: string): string {
  const decoded = decodeURIComponent(uri);
  const tree = decoded.split('/tree/')[1] ?? decoded;
  const path = tree.split(':').slice(1).join(':') || tree;
  return path.replace(/\/document\/.*$/, '') || 'Chosen folder';
}

let running = false;

/** Writes a backup into the chosen folder now. Errors are saved for Settings to show. */
export async function writeAutoBackup(db: SQLiteDatabase): Promise<boolean> {
  const settings = await getSettings(db);
  if (!settings.autoBackupFolder || running) return false;
  running = true;
  try {
    const folder = new Directory(settings.autoBackupFolder);
    const name = `${PREFIX}${new Date().toISOString().slice(0, 10)}.json`;
    const backup = JSON.stringify(await createBackup(db));
    const existing = folder.list().filter((f): f is File => f instanceof File);
    const named = existing.map((f) => ({ file: f, name: fileBackupName(f) }));
    const todayFiles = named.filter((entry) => entry.name === name).map((entry) => entry.file);

    let written: File;
    if (todayFiles.length > 0) {
      written = todayFiles[0];
      // SAF's `write()` uses `"w"` without `"t"`, which can leave trailing bytes if the new
      // backup is shorter; `FileMode.Truncate` (`"wt"`) truncates before writing.
      if (typeof written.open === 'function') {
        const handle = written.open(FileMode?.Truncate ?? ('wt' as FileMode));
        try {
          handle.writeBytes(new TextEncoder().encode(backup));
        } finally {
          handle.close();
        }
      } else {
        written.write(backup);
      }
    } else {
      written = folder.createFile(name, 'application/json');
      written.write(backup);
    }

    // Verify the written backup before deleting duplicates or older backups.
    if (written.exists === false || (typeof written.size === 'number' && written.size === 0)) {
      throw new Error('Backup file could not be verified.');
    }
    if (typeof written.text === 'function') {
      const verifyText = await written.text();
      if (verifyText !== backup) {
        throw new Error('Backup file verification mismatch.');
      }
    }

    for (const dup of todayFiles.slice(1)) {
      dup.delete();
    }
    const old = new Set(
      backupsToRemove([
        name,
        ...new Set(named.filter((entry) => entry.name !== name).map((entry) => entry.name)),
      ]),
    );
    for (const entry of named) {
      if (old.has(entry.name)) entry.file.delete();
    }

    await setSetting(db, 'lastAutoBackupAt', Date.now());
    await setSetting(db, 'autoBackupError', null);
    return true;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    await setSetting(db, 'autoBackupError', `Couldn’t write to the backup folder (${reason}).`);
    return false;
  } finally {
    running = false;
  }
}

/** Backs up if one is due. */
export async function runAutoBackupIfDue(db: SQLiteDatabase) {
  const s = await getSettings(db);
  if (s.autoBackupFolder && isBackupDue(s.autoBackup, s.lastAutoBackupAt)) {
    await writeAutoBackup(db);
  }
}
