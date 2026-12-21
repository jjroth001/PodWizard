import type { SQLiteDatabase } from 'expo-sqlite';
import React from 'react';

import { PlayerCore } from '@modules/player-core/src';
import { unmarkAdSegment } from '@/ads/mark';
import { applyPendingState, writeAutoLibrary } from '@/auto/snapshot';
import { addBookmark } from '@/db/bookmarks';
import {
  dequeue,
  getEpisode,
  getPodcastSettings,
  keepInQueue,
  listQueue,
  popQueue,
  savePosition,
  setPlayed,
} from '@/db/library';
import { getSettings, setSetting } from '@/db/settings';
import { removeDownload } from '@/downloads/downloads';
import { passageBefore } from '@/transcripts/passages';
import { ensureTranscript } from '@/transcripts/transcripts';

import { ensureChapters } from './chapters';
import {
  dismissSkipNotice,
  flushPlayerOnBackground,
  nextChapter,
  playEpisode,
  setStopAtEndOfEpisode,
  startPlayerSync,
  undoSkip,
  useSkipNotice,
} from './controller';
import { engine, IDLE_STATE, type PlayerEvent, type PlayerState } from './engine';
import { flushStats, trackSkip } from './stats';
import { applyExpected } from './use-player';

jest.mock('expo-sqlite', () => ({
  addDatabaseChangeListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock('@modules/player-core/src', () => ({
  PlayerCore: {
    setPlayerSyncActive: jest.fn(),
    setShakeToExtend: jest.fn(),
    takePendingState: jest.fn(() => ({ positions: [], bookmarks: [], nowPlaying: null })),
    setAutoLibrary: jest.fn(),
  },
}));

jest.mock('./engine', () => {
  const listeners = new Set<CallableFunction>();
  const idle = {
    id: null,
    state: 'idle',
    playing: false,
    playWhenReady: false,
    positionMs: 0,
    durationMs: null,
    bufferedMs: 0,
    speed: 1,
    trimSilence: 'off',
    volumeBoost: false,
    sleepRemainingMs: null,
  };
  return {
    IDLE_STATE: idle,
    engine: {
      kind: 'native',
      load: jest.fn(async () => {}),
      play: jest.fn(async () => {}),
      pause: jest.fn(async () => {}),
      seekTo: jest.fn(async () => {}),
      skipBack: jest.fn(async () => {}),
      skipForward: jest.fn(async () => {}),
      setSpeed: jest.fn(async () => {}),
      setTrimSilence: jest.fn(async () => {}),
      setVolumeBoost: jest.fn(async () => {}),
      setSkipIntervals: jest.fn(async () => {}),
      setSleepTimer: jest.fn(async () => {}),
      setHeadsetActions: jest.fn(),
      stop: jest.fn(async () => {}),
      getState: jest.fn(async () => ({ ...idle })),
      subscribe: jest.fn((listener: CallableFunction) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      __emit(ev: unknown) {
        listeners.forEach((l) => l(ev));
      },
      __clearListeners() {
        listeners.clear();
      },
    },
  };
});

jest.mock('@/ads/mark', () => ({
  unmarkAdSegment: jest.fn(async () => {}),
}));

jest.mock('@/db/library', () => ({
  dequeue: jest.fn(async () => {}),
  getEpisode: jest.fn(),
  getPodcastSettings: jest.fn(),
  keepInQueue: jest.fn(async () => {}),
  popQueue: jest.fn(),
  savePosition: jest.fn(async () => {}),
  setArchived: jest.fn(async () => {}),
  setPlayed: jest.fn(async () => {}),
  setPodcastSetting: jest.fn(async () => {}),
  listDownloads: jest.fn(async () => []),
  listInProgress: jest.fn(async () => []),
  listLibrary: jest.fn(async () => []),
  listNewReleases: jest.fn(async () => []),
  listQueue: jest.fn(async () => []),
  listEpisodes: jest.fn(async () => []),
}));

jest.mock('@/db/playlists', () => ({
  listPlaylists: jest.fn(async () => []),
  playlistEpisodes: jest.fn(async () => []),
}));

jest.mock('@/db/settings', () => ({
  getSettings: jest.fn(),
  setSetting: jest.fn(async () => {}),
}));

jest.mock('@/db/bookmarks', () => ({
  addBookmark: jest.fn(async () => 1),
  deleteBookmark: jest.fn(async () => {}),
}));

jest.mock('@/downloads/downloads', () => ({
  removeDownload: jest.fn(async () => {}),
}));

jest.mock('@/transcripts/passages', () => ({
  passageBefore: jest.fn(async () => null),
}));

jest.mock('@/transcripts/transcripts', () => ({
  ensureTranscript: jest.fn(async () => null),
}));

jest.mock('./chapters', () => ({
  ensureChapters: jest.fn(async () => {}),
  saveEmbeddedChapters: jest.fn(async () => {}),
}));

jest.mock('./stats', () => ({
  flushStats: jest.fn(async () => {}),
  trackSkip: jest.fn(),
  trackState: jest.fn(),
}));

const mockCore = PlayerCore as unknown as {
  setPlayerSyncActive: jest.Mock;
  takePendingState: jest.Mock;
  setAutoLibrary: jest.Mock;
};
const mockEngine = engine as unknown as {
  load: jest.Mock;
  setSpeed: jest.Mock;
  setTrimSilence: jest.Mock;
  setVolumeBoost: jest.Mock;
  seekTo: jest.Mock;
  stop: jest.Mock;
  getState: jest.Mock;
  __emit: (event: PlayerEvent) => void;
  __clearListeners: () => void;
};
const mockGetEpisode = getEpisode as jest.Mock;
const mockGetPodcastSettings = getPodcastSettings as jest.Mock;
const mockPopQueue = popQueue as jest.Mock;
const mockGetSettings = getSettings as jest.Mock;
const mockSetSetting = setSetting as jest.Mock;
const mockPassageBefore = passageBefore as jest.Mock;

const report = (patch: Partial<PlayerState>): PlayerState => ({
  ...IDLE_STATE,
  id: '7',
  state: 'ready',
  positionMs: 60_000,
  durationMs: 3_600_000,
  ...patch,
});

const emit = (event: PlayerEvent) => mockEngine.__emit(event);

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('instant play/pause and seeking', () => {
  const tapped = { at: 1000, patch: { playWhenReady: true, positionMs: 90_000 } };

  it('keeps what you tapped over a report sent before the player heard it', () => {
    const shown = applyExpected(report({}), '7', tapped, 1300);
    expect(shown.playWhenReady).toBe(true);
    expect(shown.positionMs).toBe(90_000);
  });

  it('takes the player’s word once it agrees, or after a moment', () => {
    expect(
      applyExpected(report({ playWhenReady: true, positionMs: 90_400 }), '7', tapped, 1300),
    ).toMatchObject({ positionMs: 90_400 });
    expect(applyExpected(report({}), '7', tapped, 2000).playWhenReady).toBe(false);
  });

  it('ignores the tap for a different episode', () => {
    expect(applyExpected(report({ id: '8' }), '7', tapped, 1300).playWhenReady).toBe(false);
  });

  it('keeps showing a newly started episode over late updates about the old one', () => {
    const started = {
      at: 1000,
      patch: { id: '9', state: 'buffering' as const, playWhenReady: true },
    };
    expect(applyExpected(report({ id: '7' }), '9', started, 1500)).toMatchObject({
      id: '9',
      playWhenReady: true,
    });
    expect(
      applyExpected(
        report({ id: '9', state: 'ready', playing: true, playWhenReady: true }),
        '9',
        started,
        1600,
      ).state,
    ).toBe('ready');
  });
});

describe('player controller and Android Auto sync', () => {
  const defaultSettings = {
    speed: 1.2,
    trimSilence: 'off',
    volumeBoost: false,
    skipBackS: 10,
    skipForwardS: 30,
    headsetDouble: 'skipForward',
    headsetTriple: 'skipBack',
    shakeToExtend: false,
    nowPlaying: null,
    autoPlayNext: true,
    upNextShuffle: false,
    deletePlayedDownloads: true,
    adSkip: true,
    adSensitivity: 'balanced',
  };

  const makeEpisode = (id: number, overrides: Record<string, unknown> = {}) => ({
    id,
    podcast_id: 1,
    guid: `guid-${id}`,
    title: `Ep ${id}`,
    description: null,
    link: null,
    pub_date: 1000,
    duration_s: 600,
    enclosure_url: `https://example.com/${id}.mp3`,
    mime: 'audio/mpeg',
    media_type: 'audio',
    artwork_url: null,
    transcript_url: null,
    chapters_url: null,
    season: null,
    number: null,
    position_s: 0,
    played: 0,
    starred: 0,
    archived: 0,
    download_status: null,
    local_path: null,
    podcast_title: 'Test Show',
    podcast_author: null,
    podcast_artwork: null,
    ...overrides,
  });

  const makeDb = (
    handlers: {
      getFirstAsync?: (sql: string, ...args: unknown[]) => Promise<unknown>;
      getAllAsync?: (sql: string, ...args: unknown[]) => Promise<unknown[]>;
      runAsync?: (sql: string, ...args: unknown[]) => Promise<unknown>;
    } = {},
  ) =>
    ({
      getFirstAsync: jest.fn(handlers.getFirstAsync ?? (async () => null)),
      getAllAsync: jest.fn(handlers.getAllAsync ?? (async () => [])),
      runAsync: jest.fn(handlers.runAsync ?? (async () => ({ changes: 1, lastInsertRowId: 1 }))),
    }) as unknown as SQLiteDatabase;

  beforeEach(() => {
    jest.clearAllMocks();
    mockEngine.__clearListeners();
    setStopAtEndOfEpisode(false);
    dismissSkipNotice();
    mockGetSettings.mockResolvedValue({ ...defaultSettings });
    mockGetPodcastSettings.mockResolvedValue({
      speed: null,
      trim_silence: null,
      volume_boost: null,
      skip_start_s: null,
      skip_end_s: null,
      ad_skip_enabled: null,
    });
    mockPopQueue.mockResolvedValue(null);
    mockEngine.getState.mockResolvedValue({ ...IDLE_STATE });
    mockCore.takePendingState.mockReturnValue({
      positions: [],
      bookmarks: [],
      nowPlaying: null,
    });
  });

  it('calls setPlayerSyncActive and runs applyPendingState before getSettings on cold start', async () => {
    const order: string[] = [];
    mockCore.takePendingState.mockImplementation(() => {
      order.push('takePendingState');
      return { positions: [], bookmarks: [], nowPlaying: '15' };
    });
    mockSetSetting.mockImplementation(async (_db: unknown, key: unknown) => {
      order.push(`setSetting:${String(key)}`);
    });
    mockGetSettings.mockImplementation(async () => {
      order.push('getSettings');
      return { ...defaultSettings, nowPlaying: 15 };
    });
    mockGetEpisode.mockResolvedValue(makeEpisode(15));

    const db = makeDb();
    const stop = startPlayerSync(db);
    expect(mockCore.setPlayerSyncActive).toHaveBeenCalledWith(true);

    await flushMicrotasks();
    await flushMicrotasks();

    expect(order.indexOf('takePendingState')).toBeLessThan(order.indexOf('getSettings'));
    expect(mockEngine.load).toHaveBeenCalledWith(
      expect.objectContaining({ id: '15', playWhenReady: false }),
    );
    emit({ type: 'state', state: report({ id: '15', playing: true }) });

    stop();
    expect(mockCore.setPlayerSyncActive).toHaveBeenCalledWith(false);
  });

  it('makes applyPendingState single-flight and cleans up ended items and bookmarks', async () => {
    let resolveStateRow!: (v: unknown) => void;
    mockCore.takePendingState.mockReturnValue({
      positions: [{ id: '21', positionMs: 600_000, at: 2000, ended: true }],
      bookmarks: [{ id: '22', positionMs: 45_000, at: 3000 }],
      nowPlaying: '22',
    });
    mockPassageBefore.mockResolvedValue({ title: 'Key quote', text: 'Important words' });

    const db = makeDb({
      getFirstAsync: () =>
        new Promise((resolve) => {
          resolveStateRow = resolve;
        }),
    });

    const p1 = applyPendingState(db);
    const p2 = applyPendingState(db);
    expect(p1).toBe(p2);
    expect(mockCore.takePendingState).toHaveBeenCalledTimes(1);

    await flushMicrotasks();
    resolveStateRow({ updated_at: 1000 });
    await p1;

    expect(setPlayed).toHaveBeenCalledWith(db, 21, true);
    expect(dequeue).toHaveBeenCalledWith(db, 21);
    expect(removeDownload).toHaveBeenCalledWith(db, 21);
    expect(addBookmark).toHaveBeenCalledWith(db, 22, 45, 'Key quote', 'Important words', 3000);
    expect(setSetting).toHaveBeenCalledWith(db, 'nowPlaying', 22);
  });

  it('shows an error notice on playback errors and flushes position on background', async () => {
    const spy = jest
      .spyOn(React, 'useSyncExternalStore')
      .mockImplementation((_sub, getSnap) => getSnap());
    const db = makeDb();
    const stop = startPlayerSync(db);
    try {
      await flushMicrotasks();

      emit({ type: 'error', id: '7', message: 'Network error' });
      expect(useSkipNotice()).toMatchObject({
        label: 'Couldn’t play this episode. Check your connection or download it.',
        undo: null,
      });

      emit({ type: 'state', state: report({ id: '7', positionMs: 123_000, playing: true }) });
      await flushMicrotasks();

      await flushPlayerOnBackground(db);
      expect(savePosition).toHaveBeenCalledWith(db, 7, 123);
      expect(flushStats).toHaveBeenCalledWith(db, true);
    } finally {
      stop();
      spy.mockRestore();
    }
  });

  it('ignores stale playEpisode calls when a newer tap supersedes them', async () => {
    let resolveFirstEp!: (v: unknown) => void;
    mockGetEpisode
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstEp = resolve;
          }),
      )
      .mockResolvedValueOnce(makeEpisode(2));

    const db = makeDb();
    const first = playEpisode(db, 1);
    const second = playEpisode(db, 2);
    await second;
    resolveFirstEp(makeEpisode(1));
    await first;

    expect(mockEngine.load).toHaveBeenCalledTimes(1);
    expect(mockEngine.load).toHaveBeenCalledWith(expect.objectContaining({ id: '2' }));
    emit({ type: 'state', state: report({ id: '2', playing: true }) });
  });

  it('handles stopAtEnd cleanly when episode ends without leaving an ended episode paused', async () => {
    const db = makeDb();
    const stop = startPlayerSync(db);
    await flushMicrotasks();

    setStopAtEndOfEpisode(true);
    mockPopQueue.mockResolvedValueOnce(null);
    emit({ type: 'ended', id: '7' });
    await flushMicrotasks();

    expect(setSetting).toHaveBeenCalledWith(db, 'nowPlaying', null);
    expect(mockEngine.stop).toHaveBeenCalled();

    setStopAtEndOfEpisode(true);
    mockPopQueue.mockResolvedValueOnce(9);
    mockGetEpisode.mockResolvedValueOnce(makeEpisode(9));
    emit({ type: 'ended', id: '8' });
    await flushMicrotasks();

    expect(mockEngine.load).toHaveBeenCalledWith(
      expect.objectContaining({ id: '9', playWhenReady: false }),
    );
    emit({ type: 'state', state: report({ id: '9', playing: true }) });
    stop();
  });

  it('handles external car episode switches, unchecked final chapters, and nextChapter filtering', async () => {
    mockGetEpisode.mockResolvedValue(makeEpisode(50, { duration_s: 300 }));
    mockGetPodcastSettings.mockResolvedValue({
      speed: 1.5,
      trim_silence: 'aggressive',
      volume_boost: 1,
      skip_start_s: 0,
      skip_end_s: 0,
      ad_skip_enabled: 1,
    });
    const db = makeDb({
      getAllAsync: async (sql: string) => {
        if (sql.includes('FROM chapter')) {
          return [{ start_s: 250, end_s: null, title: 'Outro' }];
        }
        return [];
      },
      getFirstAsync: async (sql: string) => {
        if (sql.includes('selected = 1')) return { start_s: 120 };
        return null;
      },
    });

    const stop = startPlayerSync(db);
    await flushMicrotasks();

    emit({ type: 'state', state: report({ id: '49', positionMs: 40_000, playing: true }) });
    await flushMicrotasks();

    emit({
      type: 'state',
      state: report({ id: '50', positionMs: 10_000, durationMs: 300_000, playing: true }),
    });
    await flushMicrotasks();
    await flushMicrotasks();

    expect(savePosition).toHaveBeenCalledWith(db, 49, 40);
    expect(keepInQueue).toHaveBeenCalledWith(db, 49, 40);
    expect(mockEngine.setSpeed).toHaveBeenCalledWith(1.5);
    expect(mockEngine.setTrimSilence).toHaveBeenCalledWith('aggressive');
    expect(mockEngine.setVolumeBoost).toHaveBeenCalledWith(true);
    expect(dequeue).toHaveBeenCalledWith(db, 50);
    expect(ensureChapters).toHaveBeenCalledWith(db, 50);
    expect(ensureTranscript).toHaveBeenCalledWith(db, 50);

    await nextChapter(db);
    expect(db.getFirstAsync).toHaveBeenCalledWith(
      expect.stringContaining('selected = 1'),
      50,
      expect.any(Number),
    );

    emit({
      type: 'state',
      state: report({ id: '50', positionMs: 260_000, durationMs: 300_000, playing: true }),
    });
    await flushMicrotasks();

    expect(trackSkip).toHaveBeenCalledWith(50, 40);
    expect(setPlayed).toHaveBeenCalledWith(db, 50, true);
    stop();
  });

  it('serializes per-show settings in writeAutoLibrary', async () => {
    (listQueue as jest.Mock).mockResolvedValueOnce([makeEpisode(10, { podcast_id: 3 })]);
    mockGetSettings.mockResolvedValue({ ...defaultSettings, speed: 1, trimSilence: 'off' });

    const db = makeDb({
      getAllAsync: async (sql: string) => {
        if (sql.includes('podcast_settings')) {
          return [
            { podcast_id: 3, speed: 1.75, trim_silence: 'mild', volume_boost: 1, skip_start_s: 15 },
          ];
        }
        return [];
      },
    });

    await writeAutoLibrary(db);

    const payload = JSON.parse(mockCore.setAutoLibrary.mock.calls[0][0]);
    expect(payload.sections[0].episodes[0]).toMatchObject({
      id: 10,
      speed: 1.75,
      trimSilence: 'mild',
      volumeBoost: true,
      skipStartMs: 15_000,
    });
  });

  it('unmarks overlapping ad segments when Undo is used on a skipped ad', async () => {
    const spy = jest
      .spyOn(React, 'useSyncExternalStore')
      .mockImplementation((_sub, getSnap) => getSnap());
    const ep = makeEpisode(60, { duration_s: 600 });
    mockGetEpisode.mockResolvedValue(ep);
    const db = makeDb({
      getAllAsync: async (sql: string) => {
        if (sql.includes('FROM ad_segment')) {
          return [{ id: 91, start_s: 100, end_s: 130 }];
        }
        return [];
      },
    });

    const stop = startPlayerSync(db);
    try {
      await flushMicrotasks();
      await playEpisode(db, 60);
      emit({
        type: 'state',
        state: report({ id: '60', positionMs: 105_000, durationMs: 600_000, playing: true }),
      });
      await flushMicrotasks();

      expect(mockEngine.seekTo).toHaveBeenCalledWith(130_000);
      const notice = useSkipNotice();
      expect(notice?.label).toBe('Skipped ad');
      undoSkip(notice!);
      await flushMicrotasks();

      expect(mockEngine.seekTo).toHaveBeenCalledWith(100_000);
      expect(unmarkAdSegment).toHaveBeenCalledWith(db, ep, 100, 130);
    } finally {
      stop();
      spy.mockRestore();
    }
  });
});
