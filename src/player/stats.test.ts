import type { SQLiteDatabase } from 'expo-sqlite';

import type { PlayerState } from './engine';
import { flushStats, measure, trackState } from './stats';

describe('listening stats', () => {
  it('counts listening and time saved by speed', () => {
    const m = measure({ wall: 0, pos: 10 }, { wall: 2000, pos: 13 }, 1.5, false);
    expect(m.listened).toBe(2);
    expect(m.speed).toBeCloseTo(1);
    expect(m.silence).toBe(0);
  });

  it('counts trimmed silence as media running ahead of the clock when skippedSilenceMs is absent', () => {
    const m = measure({ wall: 0, pos: 0 }, { wall: 1000, pos: 1.4 }, 1, true);
    expect(m.silence).toBeCloseTo(0.4);
  });

  it('ignores pauses and seeks', () => {
    expect(measure({ wall: 0, pos: 0 }, { wall: 60_000, pos: 60 }, 1, true).listened).toBe(0);
    expect(measure({ wall: 0, pos: 0 }, { wall: 1000, pos: 31 }, 1, true).silence).toBe(0);
  });

  it('uses hardware skippedSilenceMs even for pauses longer than wall * 2', () => {
    const m = measure(
      { wall: 0, pos: 10, skippedSilenceMs: 1000 },
      { wall: 1000, pos: 13.5, skippedSilenceMs: 3500 },
      1,
      true,
    );
    expect(m.listened).toBe(1);
    expect(m.silence).toBeCloseTo(2.5);
  });

  it('avoids clock-jitter false positives when skippedSilenceMs delta is 0', () => {
    const m = measure(
      { wall: 0, pos: 10, skippedSilenceMs: 1000 },
      { wall: 1000, pos: 11.2, skippedSilenceMs: 1000 },
      1,
      true,
    );
    expect(m.silence).toBe(0);
  });

  it('ignores initial null, negative, or oversized skippedSilenceMs deltas', () => {
    expect(
      measure(
        { wall: 0, pos: 10, skippedSilenceMs: null },
        { wall: 1000, pos: 12, skippedSilenceMs: 5000 },
        1,
        true,
      ).silence,
    ).toBe(0);
    expect(
      measure(
        { wall: 0, pos: 10, skippedSilenceMs: 5000 },
        { wall: 1000, pos: 11, skippedSilenceMs: 1000 },
        1,
        true,
      ).silence,
    ).toBe(0);
    expect(
      measure(
        { wall: 0, pos: 10, skippedSilenceMs: 1000 },
        { wall: 1000, pos: 61, skippedSilenceMs: 61_000 },
        1,
        true,
      ).silence,
    ).toBe(0);
  });

  it('tracks skippedSilenceMs across trackState calls and flushes to listen_event', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    const inserts: unknown[][] = [];
    const db = {
      getFirstAsync: jest.fn(async () => null),
      runAsync: jest.fn(async (_sql: string, ...args: unknown[]) => {
        inserts.push(args);
        return { changes: 1, lastInsertRowId: 1 };
      }),
    } as unknown as SQLiteDatabase;

    const base: PlayerState = {
      id: '42',
      state: 'ready',
      playing: true,
      playWhenReady: true,
      positionMs: 10_000,
      durationMs: 600_000,
      bufferedMs: 0,
      speed: 1,
      trimSilence: 'mild',
      volumeBoost: false,
      sleepRemainingMs: null,
      skippedSilenceMs: 500,
    };

    try {
      nowSpy.mockReturnValue(1_000_000);
      trackState(base);

      nowSpy.mockReturnValue(1_001_000);
      trackState({ ...base, positionMs: 12_800, skippedSilenceMs: 2300 });

      nowSpy.mockReturnValue(1_002_000);
      trackState({ ...base, playing: false, playWhenReady: false, positionMs: 12_800 });

      await flushStats(db, true);

      expect(inserts).toHaveLength(1);
      expect(inserts[0][0]).toBe(42);
      expect(inserts[0][2]).toBeCloseTo(1); // listened_s
      expect(inserts[0][4]).toBeCloseTo(1.8); // saved_silence_s
    } finally {
      nowSpy.mockRestore();
    }
  });
});
