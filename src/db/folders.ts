import type { SQLiteDatabase } from 'expo-sqlite';

import { inTransaction } from './library';

export const FOLDER_COLORS = [
  '#E07A5F',
  '#F2B880',
  '#81B29A',
  '#5B8DEF',
  '#9B7BFF',
  '#D9667A',
  '#8C8A84',
];

export type FolderRow = { id: number; name: string; color: string; sort_order: number };

export type LibraryFolder = FolderRow & {
  podcast_count: number;
  new_count: number;
  /** Up to four covers for the folder's tile. */
  artworks: (string | null)[];
};

export async function listFolders(db: SQLiteDatabase): Promise<LibraryFolder[]> {
  const folders = await db.getAllAsync<FolderRow & { podcast_count: number; new_count: number }>(`
    SELECT f.*,
      (SELECT COUNT(*) FROM podcast p WHERE p.folder_id = f.id AND p.subscribed = 1) AS podcast_count,
      (SELECT COUNT(*) FROM episode e JOIN podcast p ON p.id = e.podcast_id
         LEFT JOIN episode_state s ON s.episode_id = e.id
       WHERE p.folder_id = f.id AND p.subscribed = 1 AND (p.new_since <= 0 OR e.pub_date >= p.new_since)
         AND COALESCE(s.played, 0) = 0 AND COALESCE(s.archived, 0) = 0) AS new_count
    FROM folder f ORDER BY f.sort_order, f.name COLLATE NOCASE`);
  const artRows = await db.getAllAsync<{ folder_id: number; artwork_url: string | null }>(`
    SELECT folder_id, artwork_url FROM (
      SELECT folder_id, artwork_url,
             ROW_NUMBER() OVER (PARTITION BY folder_id ORDER BY title COLLATE NOCASE) AS rn
      FROM podcast WHERE folder_id IS NOT NULL AND subscribed = 1
    ) WHERE rn <= 4 ORDER BY folder_id, rn`);
  const artByFolder = new Map<number, (string | null)[]>();
  for (const row of artRows) {
    const list = artByFolder.get(row.folder_id);
    if (list) list.push(row.artwork_url);
    else artByFolder.set(row.folder_id, [row.artwork_url]);
  }
  return folders.map((f) => ({ ...f, artworks: artByFolder.get(f.id) ?? [] }));
}

export function getFolder(db: SQLiteDatabase, id: number) {
  return db.getFirstAsync<FolderRow>('SELECT * FROM folder WHERE id = ?', id);
}

export async function createFolder(
  db: SQLiteDatabase,
  name: string,
  color?: string,
  sortOrder?: number,
): Promise<number> {
  const count =
    color === undefined || sortOrder === undefined
      ? await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM folder')
      : null;
  const result = await db.runAsync(
    'INSERT INTO folder (name, color, sort_order) VALUES (?, ?, ?)',
    name.trim() || 'Folder',
    color ?? FOLDER_COLORS[(count?.n ?? 0) % FOLDER_COLORS.length],
    sortOrder ?? count?.n ?? 0,
  );
  return result.lastInsertRowId;
}

export async function renameFolder(db: SQLiteDatabase, id: number, name: string) {
  await db.runAsync('UPDATE folder SET name = ? WHERE id = ?', name.trim() || 'Folder', id);
}

export async function setFolderColor(db: SQLiteDatabase, id: number, color: string) {
  await db.runAsync('UPDATE folder SET color = ? WHERE id = ?', color, id);
}

/** Deleting a folder keeps its podcasts; they go back to the main list. */
export async function deleteFolder(db: SQLiteDatabase, id: number) {
  await db.runAsync('DELETE FROM folder WHERE id = ?', id);
}

/**
 * Saves your own library order (drag and drop): folders and podcasts share one sequence, so a
 * folder can sit between two podcasts.
 */
export async function saveLibraryOrder(
  db: SQLiteDatabase,
  items: { kind: 'folder' | 'podcast'; id: number }[],
) {
  await inTransaction(db, async () => {
    for (const [i, item] of items.entries()) {
      await db.runAsync(
        `UPDATE ${item.kind === 'folder' ? 'folder' : 'podcast'} SET sort_order = ? WHERE id = ?`,
        i,
        item.id,
      );
    }
  });
}

/** Sets which podcasts are in a folder: these ones in, any others it had back out. */
export async function setFolderPodcasts(
  db: SQLiteDatabase,
  folderId: number,
  podcastIds: number[],
) {
  await inTransaction(db, async () => {
    await db.runAsync('UPDATE podcast SET folder_id = NULL WHERE folder_id = ?', folderId);
    for (const id of podcastIds) {
      await db.runAsync('UPDATE podcast SET folder_id = ? WHERE id = ?', folderId, id);
    }
  });
}

export async function movePodcastToFolder(
  db: SQLiteDatabase,
  podcastId: number,
  folderId: number | null,
) {
  await db.runAsync('UPDATE podcast SET folder_id = ? WHERE id = ?', folderId, podcastId);
}
