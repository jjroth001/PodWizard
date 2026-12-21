import { PlayerCore, type DownloadEvent } from '@modules/player-core/src';
import { savePosition } from '@/db/library';
import { setSetting } from '@/db/settings';
import { addPodcast, testDb } from '@/db/testing';

import { runSteps } from '@/lib/steps';

import {
  applyDownloadEvent,
  downloadStateFor,
  enforceStorageCap,
  reconcileDownloads,
} from './downloads';

jest.mock('@modules/player-core/src', () => ({
  PlayerCore: {
    listDownloads: jest.fn(() => []),
    activeDownloads: jest.fn(async () => []),
    deleteDownload: jest.fn(),
  },
}));

const mockPlayerCore = PlayerCore as unknown as {
  listDownloads: jest.Mock;
  activeDownloads: jest.Mock;
  deleteDownload: jest.Mock;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayerCore.listDownloads.mockReturnValue([]);
  mockPlayerCore.activeDownloads.mockResolvedValue([]);
});

const event = (
  state: DownloadEvent['state'],
  extra: Partial<DownloadEvent> = {},
): DownloadEvent => ({
  key: '1:e1',
  state,
  progress: 0,
  written: 0,
  uri: null,
  bytes: 0,
  error: null,
  ...extra,
});

const row = (raw: ReturnType<typeof testDb>['raw']) =>
  raw
    .prepare(
      'SELECT download_status, local_path, updated_at FROM episode_state WHERE episode_id = 101',
    )
    .get() as { download_status: string | null; local_path: string | null; updated_at: number };

describe('downloadStateFor', () => {
  it('maps what the downloader reports to the library', () => {
    expect(downloadStateFor({ state: 'done', uri: 'file:///a.mp3' })).toEqual({
      status: 'done',
      localPath: 'file:///a.mp3',
    });
    expect(downloadStateFor({ state: 'cancelled', uri: null })).toEqual({
      status: null,
      localPath: null,
    });
    expect(downloadStateFor({ state: 'downloading', uri: null })).toEqual({
      status: 'downloading',
      localPath: null,
    });
  });
});

describe('applyDownloadEvent', () => {
  it('writes when a download changes state, not for each percent on the way', async () => {
    const { db, raw, writes } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });

    await applyDownloadEvent(db, event('downloading', { progress: 0.01 }));
    expect(row(raw).download_status).toBe('downloading');
    const afterStart = writes();

    for (let percent = 2; percent < 100; percent++) {
      await applyDownloadEvent(db, event('downloading', { progress: percent / 100 }));
    }
    expect(writes()).toBe(afterStart);

    await applyDownloadEvent(db, event('done', { progress: 1, uri: 'file:///episodes/a.mp3' }));
    expect(row(raw)).toMatchObject({
      download_status: 'done',
      local_path: 'file:///episodes/a.mp3',
    });
    expect(writes()).toBeGreaterThan(afterStart);
  });

  it('leaves "when you last listened" alone', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    await savePosition(db, 101, 300);
    raw.exec('UPDATE episode_state SET updated_at = 1000 WHERE episode_id = 101');

    await applyDownloadEvent(db, event('downloading'));
    await applyDownloadEvent(db, event('done', { uri: 'file:///episodes/a.mp3' }));
    expect(row(raw).updated_at).toBe(1000);
  });

  it('clears a cancelled download and ignores episodes it does not know', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    await applyDownloadEvent(db, event('queued'));
    await applyDownloadEvent(db, event('cancelled'));
    expect(row(raw)).toMatchObject({ download_status: null, local_path: null });
    await expect(applyDownloadEvent(db, event('done', { key: '9:nope' }))).resolves.toBeUndefined();
  });
});

describe('runSteps', () => {
  it('carries on after a step fails', async () => {
    const ran: string[] = [];
    await runSteps([
      async () => void ran.push('a'),
      async () => {
        throw new Error('disk full');
      },
      async () => void ran.push('c'),
    ]);
    expect(ran).toEqual(['a', 'c']);
  });
});

describe('enforceStorageCap', () => {
  it('spares the currently playing episode even when played and oldest', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 2 });
    await setSetting(db, 'storageCapGb', 1);
    await setSetting(db, 'nowPlaying', 101);
    raw
      .prepare(
        `INSERT INTO episode_state (episode_id, played, played_at, download_status, local_path, updated_at)
         VALUES (101, 1, 100, 'done', 'file:///e1.mp3', 1),
                (102, 1, 200, 'done', 'file:///e2.mp3', 2)`,
      )
      .run();

    mockPlayerCore.listDownloads.mockReturnValue([
      { key: '1:e1', uri: 'file:///e1.mp3', bytes: 700_000_000 },
      { key: '1:e2', uri: 'file:///e2.mp3', bytes: 700_000_000 },
    ]);

    await enforceStorageCap(db);

    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledTimes(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledWith('1:e2');
    const row101 = raw
      .prepare('SELECT local_path FROM episode_state WHERE episode_id = 101')
      .get() as { local_path: string | null };
    const row102 = raw
      .prepare('SELECT local_path FROM episode_state WHERE episode_id = 102')
      .get() as { local_path: string | null };
    expect(row101.local_path).toBe('file:///e1.mp3');
    expect(row102.local_path).toBeNull();
  });
});

describe('reconcileDownloads', () => {
  it('deletes orphaned episode downloads even when the podcast exists and keeps models', async () => {
    const { db, raw } = testDb();
    addPodcast(raw, { id: 1, episodes: 1 });
    mockPlayerCore.listDownloads.mockReturnValue([
      { key: '1:missing-guid', uri: 'file:///orphan.mp3', bytes: 1000 },
      { key: 'model:tiny.en', uri: 'file:///model.bin', bytes: 5000 },
    ]);
    mockPlayerCore.activeDownloads.mockResolvedValue([
      event('downloading', { key: '1:e1', progress: 0.4 }),
    ]);

    await reconcileDownloads(db);

    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledTimes(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledWith('1:missing-guid');
    const state = raw
      .prepare('SELECT download_status, auto_downloaded FROM episode_state WHERE episode_id = 101')
      .get() as { download_status: string | null; auto_downloaded: number };
    expect(state).toEqual({ download_status: 'downloading', auto_downloaded: 1 });
  });
});
