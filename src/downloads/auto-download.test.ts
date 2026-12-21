import { PlayerCore } from '@modules/player-core/src';
import { setSetting } from '@/db/settings';
import { addPodcast, testDb } from '@/db/testing';

import {
  clearDownloadErrors,
  overLimit,
  planAutoDownloadUpgrade,
  runAutoDownloads,
} from './auto-download';

jest.mock('@modules/player-core/src', () => ({
  PlayerCore: {
    download: jest.fn(),
    deleteDownload: jest.fn(),
  },
}));

const mockPlayerCore = PlayerCore as unknown as {
  download: jest.Mock;
  deleteDownload: jest.Mock;
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('overLimit', () => {
  const downloads = [
    { id: 5, keep: false },
    { id: 4, keep: false },
    { id: 3, keep: true },
    { id: 2, keep: false },
    { id: 1, keep: false },
  ];

  it('removes automatic downloads beyond the newest N', () => {
    expect(overLimit(downloads, 2, new Set())).toEqual([2, 1]);
  });

  it('keeps ones that are queued, playing, half-listened or starred, and playlist picks', () => {
    expect(overLimit(downloads, 1, new Set([1]))).toEqual([4, 2]);
  });

  it('removes nothing within the limit', () => {
    expect(overLimit(downloads, 10, new Set())).toEqual([]);
  });
});

describe('planAutoDownloadUpgrade', () => {
  it('chooses every podcast that followed an old global setting', () => {
    expect(
      planAutoDownloadUpgrade(3, [
        { id: 1, n: null },
        { id: 2, n: 0 },
        { id: 3, n: 1 },
      ]),
    ).toEqual({ enabled: true, limit: 3, chosen: [1, 3], notChosen: [2] });
  });

  it('keeps per-podcast choices when the global setting was off', () => {
    expect(
      planAutoDownloadUpgrade(0, [
        { id: 1, n: null },
        { id: 2, n: 5 },
      ]),
    ).toEqual({ enabled: true, limit: 5, chosen: [2], notChosen: [1] });
  });

  it('leaves auto-download off for someone who never used it', () => {
    expect(planAutoDownloadUpgrade(0, [{ id: 1, n: null }])).toEqual({
      enabled: false,
      limit: 2,
      chosen: [],
      notChosen: [1],
    });
  });
});

describe('runAutoDownloads', () => {
  it('does not count failed downloads against autoDownloadLimit or evict done files', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 3 });
    await setSetting(db, 'autoDownloadUpgraded', true);
    await setSetting(db, 'autoDownloadNew', true);
    await setSetting(db, 'autoDownloadLimit', 2);
    raw.prepare('INSERT INTO podcast_settings (podcast_id, auto_download_n) VALUES (1, 1)').run();

    // Newest episode (103) failed; 102 and 101 completed. 103 must not evict 101.
    raw
      .prepare(
        `INSERT INTO episode_state (episode_id, download_status, local_path, auto_downloaded, updated_at)
         VALUES (103, 'failed', NULL, 1, 3),
                (102, 'done', 'file:///e2.mp3', 1, 2),
                (101, 'done', 'file:///e1.mp3', 1, 1)`,
      )
      .run();

    await runAutoDownloads(db);

    expect(mockPlayerCore.deleteDownload).not.toHaveBeenCalled();
    const statuses = raw
      .prepare('SELECT episode_id, download_status FROM episode_state ORDER BY episode_id')
      .all() as { episode_id: number; download_status: string | null }[];
    expect(statuses).toEqual([
      { episode_id: 101, download_status: 'done' },
      { episode_id: 102, download_status: 'done' },
      { episode_id: 103, download_status: 'failed' },
    ]);
  });

  it('cleans up leftover auto-downloads from podcasts not in chosen unless kept', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 0 });
    addPodcast(raw, { id: 2, episodes: 3 });
    await setSetting(db, 'autoDownloadUpgraded', true);
    await setSetting(db, 'autoDownloadNew', true);
    await setSetting(db, 'autoDownloadLimit', 2);
    // Only podcast 1 is chosen; podcast 2 is not chosen.
    raw
      .prepare('INSERT INTO podcast_settings (podcast_id, auto_download_n) VALUES (1, 1), (2, 0)')
      .run();

    // 201: unkept auto-download -> should be removed.
    // 202: in queue_item -> should stay.
    // 203: starred -> should stay.
    raw
      .prepare(
        `INSERT INTO episode_state (episode_id, download_status, local_path, auto_downloaded, starred, updated_at)
         VALUES (201, 'done', 'file:///201.mp3', 1, 0, 1),
                (202, 'done', 'file:///202.mp3', 1, 0, 2),
                (203, 'done', 'file:///203.mp3', 1, 1, 3)`,
      )
      .run();
    raw.prepare('INSERT INTO queue_item (episode_id, position) VALUES (202, 1)').run();

    await runAutoDownloads(db);

    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledTimes(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledWith('2:e1');
  });
});

describe('clearDownloadErrors', () => {
  it('deletes native partial downloads and clears failed status', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    raw
      .prepare(
        `INSERT INTO episode_state (episode_id, download_status, local_path, updated_at)
         VALUES (101, 'failed', NULL, 1), (102, 'done', 'file:///e2.mp3', 2)`,
      )
      .run();

    const cleared = await clearDownloadErrors(db);

    expect(cleared).toBe(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledTimes(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledWith('1:e1');
    const row101 = raw
      .prepare('SELECT download_status FROM episode_state WHERE episode_id = 101')
      .get() as { download_status: string | null };
    const row102 = raw
      .prepare('SELECT download_status FROM episode_state WHERE episode_id = 102')
      .get() as { download_status: string | null };
    expect(row101.download_status).toBeNull();
    expect(row102.download_status).toBe('done');
  });
});
