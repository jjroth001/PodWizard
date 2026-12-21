import { runAutoArchive } from './archive';
import { addBookmark, listBookmarks } from './bookmarks';
import { createFolder, listFolders, movePodcastToFolder } from './folders';
import {
  clearNewCount,
  getEpisode,
  keepInQueue,
  listEpisodes,
  listInProgress,
  listNewReleases,
  listQueue,
  pruneUnfollowed,
  queueEpisode,
  queueEpisodes,
  queueListeners,
  savePosition,
  setArchived,
  setPlayed,
  setPodcastSetting,
  setStarred,
} from './library';
import { addToPlaylist, createPlaylist, playlistEpisodes } from './playlists';
import { setSetting } from './settings';
import { addPodcast, testDb } from './testing';

const updatedAt = (raw: ReturnType<typeof testDb>['raw'], episodeId: number) =>
  (
    raw.prepare('SELECT updated_at FROM episode_state WHERE episode_id = ?').get(episodeId) as {
      updated_at: number;
    }
  ).updated_at;

describe('episode lists', () => {
  it('leave the show notes out; the episode page still gets them', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 3 });
    await queueEpisode(db, 101, 'last');

    const listed = await listEpisodes(db, 1);
    expect(listed.map((e) => e.title)).toEqual(['Episode 3', 'Episode 2', 'Episode 1']);
    expect(listed.every((e) => e.description === null)).toBe(true);
    expect((await listQueue(db))[0].description).toBeNull();
    expect((await getEpisode(db, 101))?.description).toBe('Show notes for episode 1');
  });

  it('can read just the first few episodes of a show', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 5 });
    expect((await listEpisodes(db, 1, 'newest', 2)).map((e) => e.id)).toEqual([105, 104]);
    expect((await listEpisodes(db, 1, 'oldest', 2)).map((e) => e.id)).toEqual([101, 102]);
    expect(await listEpisodes(db, 1)).toHaveLength(5);
  });
});

describe('when you last listened', () => {
  it('is not changed by starring or archiving, so "In progress" keeps its order', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    await savePosition(db, 101, 60);
    await savePosition(db, 102, 60);
    raw.exec('UPDATE episode_state SET updated_at = 1000 WHERE episode_id = 101');
    raw.exec('UPDATE episode_state SET updated_at = 2000 WHERE episode_id = 102');

    await setStarred(db, 101, true);
    await setArchived(db, 101, true);
    await setArchived(db, 101, false);

    expect(updatedAt(raw, 101)).toBe(1000);
    expect((await getEpisode(db, 101))?.starred).toBe(1);
    expect((await listInProgress(db)).map((e) => e.id)).toEqual([102, 101]);
  });

  it('starring an episode you never started works too', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    await setStarred(db, 101, true);
    expect((await getEpisode(db, 101))?.starred).toBe(1);
    await setStarred(db, 101, false);
    expect((await getEpisode(db, 101))?.starred).toBe(0);
  });
});

describe('pruneUnfollowed', () => {
  const left = (raw: ReturnType<typeof testDb>['raw']) =>
    (raw.prepare('SELECT id FROM podcast ORDER BY id').all() as { id: number }[]).map((p) => p.id);

  it('forgets shows that were only browsed, but not followed ones or recent ones', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, subscribed: 1, episodes: 1 });
    addPodcast(raw, { id: 2, subscribed: 0, episodes: 1 });
    addPodcast(raw, { id: 3, subscribed: 0, episodes: 1, addedAt: Date.now() });
    await pruneUnfollowed(db, null);
    expect(left(raw)).toEqual([1, 3]);
  });

  it('keeps a browsed show with a download or an episode in a playlist', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 2, subscribed: 0, episodes: 1 });
    addPodcast(raw, { id: 3, subscribed: 0, episodes: 1 });
    addPodcast(raw, { id: 4, subscribed: 0, episodes: 1 });
    raw.exec(
      `INSERT INTO episode_state (episode_id, updated_at, download_status, local_path)
       VALUES (201, 1, 'done', 'file:///episodes/a.mp3')`,
    );
    await addToPlaylist(db, await createPlaylist(db, 'Road trip', 'manual'), 301);
    await pruneUnfollowed(db, null);
    expect(left(raw)).toEqual([2, 3]);
  });
});

describe('leaving an episode partway through', () => {
  const queued = async (db: ReturnType<typeof testDb>['db']) =>
    (await listQueue(db)).map((e) => e.id);

  it('puts it back at the top of Up Next', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 3 });
    await queueEpisode(db, 102, 'last');
    await queueEpisode(db, 103, 'last');
    await savePosition(db, 101, 240);

    await keepInQueue(db, 101, 240);
    expect(await queued(db)).toEqual([101, 102, 103]);

    // Already there (queued again by hand, say): it moves to the top, without a second entry.
    await keepInQueue(db, 103, 90);
    expect(await queued(db)).toEqual([103, 101, 102]);
  });

  it('works with nothing else queued, and for an episode with no saved state yet', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    await keepInQueue(db, 101, 30);
    expect(await queued(db)).toEqual([101]);
  });

  it('does not keep one you had barely started, or one you finished', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    await keepInQueue(db, 101, 4);
    await setPlayed(db, 102, true);
    await keepInQueue(db, 102, 1800);
    expect(await queued(db)).toEqual([]);
  });
});

describe('queueEpisodes, folders, playlists, archive and bookmarks', () => {
  it('queues multiple episodes in order and fires listeners once per episode', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 4 });
    await queueEpisode(db, 101, 'last');
    const seen: number[] = [];
    const listener = (_db: unknown, id: number) => seen.push(id);
    queueListeners.add(listener);
    try {
      await queueEpisodes(db, [102, 103]);
      expect((await listQueue(db)).map((e) => e.id)).toEqual([101, 102, 103]);
      expect(seen).toEqual([102, 103]);

      await queueEpisodes(db, [104, 102], true);
      expect((await listQueue(db)).map((e) => e.id)).toEqual([104, 102]);
    } finally {
      queueListeners.delete(listener);
    }
  });

  it('lists folders with up to 4 artworks in one query and accepts custom color/sortOrder', async () => {
    const { db, raw } = testDb();
    const f1 = await createFolder(db, 'News', '#123456', 5);
    for (let i = 1; i <= 5; i++) {
      addPodcast(raw, { id: i, episodes: 1 });
      raw
        .prepare('UPDATE podcast SET title = ?, artwork_url = ? WHERE id = ?')
        .run(`Show ${i}`, `https://img/${i}.jpg`, i);
      await movePodcastToFolder(db, i, f1);
    }
    const folders = await listFolders(db);
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({
      id: f1,
      name: 'News',
      color: '#123456',
      sort_order: 5,
      podcast_count: 5,
      new_count: 5,
      artworks: [
        'https://img/1.jpg',
        'https://img/2.jpg',
        'https://img/3.jpg',
        'https://img/4.jpg',
      ],
    });
  });

  it('clearNewCount clears new releases without marking episodes played', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    expect(await listNewReleases(db)).toHaveLength(2);
    await clearNewCount(db, 1);
    expect(await listNewReleases(db)).toHaveLength(0);
    expect((await getEpisode(db, 101))?.played).toBe(0);
  });

  it('adds playlist items atomically and preserves bookmark createdAt', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    const plId = await createPlaylist(db, 'Favs', 'manual');
    await addToPlaylist(db, plId, 101);
    await addToPlaylist(db, plId, 102);
    await addToPlaylist(db, plId, 101);
    const items = await playlistEpisodes(db, {
      id: plId,
      name: 'Favs',
      type: 'manual',
      rules_json: null,
      sort_order: 0,
      created_at: 1,
    });
    expect(items.map((e) => e.id)).toEqual([101, 102]);

    await addBookmark(db, 101, 45, 'Intro', null, 1234567);
    expect((await listBookmarks(db, 101))[0].created_at).toBe(1234567);
  });

  it('runAutoArchive does not overwrite updated_at and spares active downloads', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 3 });
    await setPodcastSetting(db, 1, 'archive_played_h', 1);
    await setPodcastSetting(db, 1, 'archive_inactive_h', 1);
    await setSetting(db, 'nowPlaying', null);

    // Episode 101: played long ago
    raw.exec(
      `INSERT INTO episode_state (episode_id, position_s, played, played_at, updated_at)
       VALUES (101, 0, 1, 1000, 1000)`,
    );
    // Episode 102: unstarted, currently downloading
    raw.exec(
      `INSERT INTO episode_state (episode_id, position_s, played, download_status, updated_at)
       VALUES (102, 0, 0, 'downloading', 2000)`,
    );
    // Episode 103: unstarted, old pub_date, no state row yet

    const now = 100 * 86_400_000;
    const count = await runAutoArchive(db, now);
    expect(count).toBe(2); // 101 and 103 archived, 102 kept
    expect(updatedAt(raw, 101)).toBe(1000);
    expect(updatedAt(raw, 103)).toBe(0);
    expect((await getEpisode(db, 102))?.archived).toBe(0);
  });
});
