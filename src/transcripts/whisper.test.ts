import type { SQLiteDatabase } from 'expo-sqlite';

import { PlayerCore } from '@modules/player-core/src';

import { cancelTranscription, cuesFromSegments, deleteModel, generateTranscript } from './whisper';

jest.mock('@modules/player-core/src', () => ({
  PlayerCore: {
    listDownloads: jest.fn(() => [
      { key: 'model:tiny.en', uri: 'file:///models/ggml-tiny.en.bin', bytes: 100 },
    ]),
    deleteDownload: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    decodeForSpeech: jest.fn(async () => '/tmp/ep1.wav'),
    cancelDecodeForSpeech: jest.fn(),
  },
}));

jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation(() => ({ delete: jest.fn() })),
}));

jest.mock(
  'whisper.rn',
  () => {
    const release = jest.fn(async () => {});
    return {
      __mockRelease: release,
      initWhisper: jest.fn(async () => ({
        transcribe: jest.fn(() => ({
          stop: jest.fn(async () => {}),
          promise: Promise.resolve({
            segments: [{ text: ' Hello world.', t0: 0, t1: 200 }],
            isAborted: false,
          }),
        })),
        release,
      })),
    };
  },
  { virtual: true },
);

jest.mock('@/db/settings', () => ({
  getSettings: jest.fn(async () => ({
    speechModel: 'tiny.en',
    adSkip: false,
  })),
}));

const mockPlayerCore = PlayerCore as unknown as {
  deleteDownload: jest.Mock;
  cancelDecodeForSpeech: jest.Mock;
};
const { __mockRelease: mockRelease } = jest.requireMock('whisper.rn') as {
  __mockRelease: jest.Mock;
};

describe('generated transcripts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('turns whisper.cpp segments (hundredths of a second) into cues, dropping noise tags', () => {
    expect(
      cuesFromSegments([
        { text: ' [Music]', t0: 0, t1: 300 },
        { text: ' Welcome back to the show.', t0: 300, t1: 650 },
        { text: ' Today, lighthouses.', t0: 650, t1: 900 },
      ]),
    ).toEqual([
      { start: 3, end: 9, text: 'Welcome back to the show. Today, lighthouses.', speaker: null },
    ]);
  });

  it('upserts generated transcripts without overwriting publisher ones and releases loaded model on delete', async () => {
    const runAsync = jest.fn(async () => ({}));
    const db = {
      getFirstAsync: jest.fn(async (sql: string) =>
        sql.includes('episode_state') ? { local_path: '/tmp/ep1.mp3' } : { title: 'Ep 1' },
      ),
      runAsync,
    } as unknown as SQLiteDatabase;

    await generateTranscript(db, 42);
    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining("WHERE transcript.source != 'publisher'"),
      42,
      'whisper-tiny.en',
      expect.any(String),
      expect.any(Number),
    );

    deleteModel('tiny.en');
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockPlayerCore.deleteDownload).toHaveBeenCalledWith('model:tiny.en');
  });

  it('cancels native speech decoding when transcription is cancelled', () => {
    cancelTranscription();
    expect(mockPlayerCore.cancelDecodeForSpeech).toHaveBeenCalledTimes(1);
  });
});
