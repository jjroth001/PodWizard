import { addBookmark } from './bookmarks';
import { createBackup, BACKUP_FORMAT, restoreBackup, type Backup } from './backup';
import { createFolder, listFolders, movePodcastToFolder } from './folders';
import {
  listPlaylists,
  addToPlaylist,
  createPlaylist,
  DEFAULT_RULES,
  parseRules,
} from './playlists';
import { getSettings, setSetting } from './settings';
import { addPodcast, testDb } from './testing';

const FEED = 'https://show1.example/feed.xml';

const backup: Backup = {
  app: 'Pod Wizard',
  format: BACKUP_FORMAT,
  exportedAt: 1,
  podcasts: [{ feedUrl: FEED, title: 'Show 1', subscribed: 1, folder: null, settings: {} }],
  folders: [],
  playlists: [],
  episodes: [
    {
      feedUrl: FEED,
      guid: 'e1',
      position_s: 120,
      played: 0,
      played_at: null,
      starred: 1,
      archived: 0,
      updated_at: 5,
    },
  ],
  bookmarks: [],
  queue: [],
  adVerdicts: [
    { feedUrl: FEED, guid: 'e1', start_s: 60, end_s: 95, layer: 3, user_verdict: 'ad' },
    { feedUrl: FEED, guid: 'e1', start_s: 600, end_s: 640, layer: 4, user_verdict: 'not_ad' },
  ],
  settings: {},
};

describe('restoreBackup', () => {
  it('restoring the same backup twice does not double up ads you marked', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    const neverFetched = async () => {
      throw new Error('the podcast is already here');
    };

    await restoreBackup(db, backup, neverFetched, () => {});
    await restoreBackup(db, backup, neverFetched, () => {});

    const verdicts = raw
      .prepare('SELECT start_s, user_verdict FROM ad_segment ORDER BY start_s')
      .all();
    expect(verdicts).toEqual([
      { start_s: 60, user_verdict: 'ad' },
      { start_s: 600, user_verdict: 'not_ad' },
    ]);
    const state = raw
      .prepare('SELECT position_s, starred FROM episode_state WHERE episode_id = 101')
      .get();
    expect(state).toEqual({ position_s: 120, starred: 1 });
  });

  it('overrides auto-detected ad segments with user_verdict without duplicating', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    raw.exec(
      `INSERT INTO ad_segment (episode_id, start_s, end_s, layer, confidence, user_verdict)
       VALUES (101, 600, 640, 4, 0.9, NULL)`,
    );

    await restoreBackup(
      db,
      backup,
      async () => 1,
      () => {},
    );

    const verdicts = raw
      .prepare('SELECT start_s, user_verdict FROM ad_segment ORDER BY start_s')
      .all();
    expect(verdicts).toEqual([
      { start_s: 60, user_verdict: 'ad' },
      { start_s: 600, user_verdict: 'not_ad' },
    ]);
  });

  it('round-trips listen history, podcast metadata, folders, smart/manual playlists, auto-download playlists and bookmarks', async () => {
    const src = testDb();
    addPodcast(src.raw, { id: 10, episodes: 2, addedAt: 5555 });
    src.raw.exec('UPDATE podcast SET sort_order = 7, new_since = 9999 WHERE id = 10');
    const folderId = await createFolder(src.db, 'Tech', '#5B8DEF', 3);
    await movePodcastToFolder(src.db, 10, folderId);

    const smartId = await createPlaylist(src.db, 'Tech Picks', 'smart', {
      ...DEFAULT_RULES,
      podcasts: [10],
      maxMinutes: 30,
    });
    const manualId = await createPlaylist(src.db, 'Road Trip', 'manual');
    await addToPlaylist(src.db, manualId, 1001);

    await setSetting(src.db, 'autoDownloadPlaylists', [smartId, manualId]);
    await setSetting(src.db, 'autoDownloadUpNext', true);
    await src.db.runAsync(
      "INSERT OR REPLACE INTO setting (key, value) VALUES ('playlistsSeeded', 'true')",
    );
    await addBookmark(src.db, 1001, 42, 'Quote', 'Great point', 77777);
    src.raw.exec(
      `INSERT INTO listen_event (episode_id, started_at, listened_s, saved_speed_s, saved_silence_s, saved_skip_s)
       VALUES (1001, 10000, 300, 30, 10, 5), (NULL, 20000, 120, 0, 0, 0)`,
    );

    const exported = await createBackup(src.db);
    expect(exported.podcasts[0]).toMatchObject({ sort_order: 7, added_at: 5555, new_since: 9999 });
    expect(exported.listenEvents).toHaveLength(2);
    expect(exported.autoDownloadPlaylistNames).toEqual(['Tech Picks', 'Road Trip']);
    expect(exported.playlistsSeeded).toBe(true);

    // Restore into a destination DB where the podcast gets a different ID (1 instead of 10)
    // and existing playlists already exist to test merge/update.
    const dst = testDb();
    addPodcast(dst.raw, { id: 1, episodes: 2, addedAt: 1 });
    dst.raw.exec(
      `UPDATE podcast SET feed_url = 'https://show10.example/feed.xml', title = 'Show 10' WHERE id = 1`,
    );
    const dstManual = await createPlaylist(dst.db, 'Road Trip', 'manual');
    await addToPlaylist(dst.db, dstManual, 102);

    await restoreBackup(
      dst.db,
      exported,
      async () => 1,
      () => {},
    );
    // Restore a second time to verify listenEvents deduplication
    await restoreBackup(
      dst.db,
      exported,
      async () => 1,
      () => {},
    );

    const dstPodcast = dst.raw
      .prepare('SELECT sort_order, added_at, new_since FROM podcast WHERE id = 1')
      .get();
    expect(dstPodcast).toEqual({ sort_order: 7, added_at: 5555, new_since: 9999 });

    const dstFolders = await listFolders(dst.db);
    expect(dstFolders[0]).toMatchObject({ name: 'Tech', color: '#5B8DEF', sort_order: 3 });

    const dstPlaylists = await listPlaylists(dst.db);
    const dstSmart = dstPlaylists.find((p) => p.name === 'Tech Picks')!;
    expect(parseRules(dstSmart.rules_json).podcasts).toEqual([1]);
    const dstManualItems = dst.raw
      .prepare('SELECT episode_id FROM playlist_item WHERE playlist_id = ? ORDER BY position')
      .all(dstManual) as { episode_id: number }[];
    expect(dstManualItems.map((r) => r.episode_id)).toEqual([102, 101]);

    const dstSettings = await getSettings(dst.db);
    expect(dstSettings.autoDownloadPlaylists).toEqual([dstSmart.id, dstManual]);
    expect(dstSettings.autoDownloadUpNext).toBe(true);

    const events = dst.raw
      .prepare('SELECT episode_id, started_at, listened_s FROM listen_event ORDER BY started_at')
      .all();
    expect(events).toEqual([
      { episode_id: 101, started_at: 10000, listened_s: 300 },
      { episode_id: null, started_at: 20000, listened_s: 120 },
    ]);

    const bookmark = dst.raw
      .prepare('SELECT created_at FROM bookmark WHERE episode_id = 101')
      .get();
    expect(bookmark).toEqual({ created_at: 77777 });
  });

  it('skips untrusted non-finite numbers and invalid ad verdicts', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    const badBackup: Backup = {
      ...backup,
      episodes: [
        {
          feedUrl: FEED,
          guid: 'e1',
          position_s: Number.NaN,
          played: 0,
          played_at: null,
          starred: 1,
          archived: 0,
          updated_at: 5,
        },
      ],
      adVerdicts: [
        { feedUrl: FEED, guid: 'e1', start_s: 10, end_s: 20, layer: 2, user_verdict: 'bogus' },
      ],
    };

    await restoreBackup(
      db,
      badBackup,
      async () => 1,
      () => {},
    );
    expect(raw.prepare('SELECT COUNT(*) AS n FROM episode_state').get()).toEqual({ n: 0 });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM ad_segment').get()).toEqual({ n: 0 });
  });
});
