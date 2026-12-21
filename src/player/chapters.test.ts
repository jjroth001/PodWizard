import type { SQLiteDatabase } from 'expo-sqlite';

import {
  chapterAt,
  ensureChapters,
  fillEnds,
  fromEmbedded,
  isAdTitle,
  parseChaptersJson,
  saveChapters,
} from './chapters';

const mockGetSettings = jest.fn();
const mockSetSetting = jest.fn();
const mockGetFeedLogin = jest.fn();
const mockFetchWithTimeout = jest.fn();

jest.mock('@/db/library', () => ({
  inTransaction: async (_db: unknown, fn: () => Promise<void>) => fn(),
}));

jest.mock('@/db/settings', () => ({
  getSettings: (...args: unknown[]) => mockGetSettings(...args),
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));

jest.mock('@/feeds/credentials', () => ({
  ...jest.requireActual('@/feeds/credentials'),
  getFeedLogin: (...args: unknown[]) => mockGetFeedLogin(...args),
}));

jest.mock('@/lib/http', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetchWithTimeout(...args),
}));

describe('chapters', () => {
  it('reads Podcasting 2.0 JSON, hiding toc:false markers', () => {
    const json = JSON.stringify({
      version: '1.2.0',
      chapters: [
        { startTime: 300, title: 'Interview', img: 'https://x.example/a.jpg' },
        { startTime: 0, title: 'Intro' },
        { startTime: 120, title: 'Sponsor: Acme', toc: false },
        { startTime: 900, title: 'Wrap-up', endTime: 960, url: 'https://x.example' },
      ],
    });
    expect(parseChaptersJson(json)).toEqual([
      { start: 0, end: 300, title: 'Intro', imageUrl: null, url: null },
      { start: 300, end: 900, title: 'Interview', imageUrl: 'https://x.example/a.jpg', url: null },
      { start: 900, end: 960, title: 'Wrap-up', imageUrl: null, url: 'https://x.example' },
    ]);
  });

  it('ignores bad JSON', () => {
    expect(parseChaptersJson('nope')).toEqual([]);
    expect(parseChaptersJson('{"chapters": 3}')).toEqual([]);
  });

  it('converts chapters found in the file', () => {
    expect(
      fromEmbedded([
        { startMs: 0, endMs: 0, title: 'A' },
        { startMs: 61_500, endMs: 90_000, title: null },
      ]),
    ).toEqual([
      { start: 0, end: 61.5, title: 'A', imageUrl: null, url: null },
      { start: 61.5, end: 90, title: null, imageUrl: null, url: null },
    ]);
  });

  it('fills missing ends from the next start', () => {
    expect(
      fillEnds([{ start: 0, end: null, title: null, imageUrl: null, url: null }])[0].end,
    ).toBeNull();
  });

  it.each([
    ['Sponsor break', true],
    ['A word from our sponsors', true],
    ['AD BREAK', true],
    ['Promo: other show', true],
    ['Adam joins us', false],
    [null, false],
  ])('ad title %s → %s', (title, expected) => {
    expect(isAdTitle(title, ['sponsor', 'advertisement', 'ad break', 'promo'])).toBe(expected);
  });

  it('finds the chapter at a position', () => {
    const chapters = [
      { start_s: 0, end_s: 60 },
      { start_s: 60, end_s: null },
    ];
    expect(chapterAt(chapters, 30)?.index).toBe(0);
    expect(chapterAt(chapters, 61)?.index).toBe(1);
    expect(chapterAt([], 5)).toBeNull();
  });

  it('preserves manually unchecked chapters within 1 second when saving incoming chapters', async () => {
    mockGetSettings.mockResolvedValue({
      adSkip: true,
      adKeywords: ['sponsor'],
      privateFeeds: [],
    });
    const inserted: { start: number; selected: number }[] = [];
    const db = {
      getFirstAsync: jest.fn(async () => ({ ad_skip_enabled: null })),
      getAllAsync: jest.fn(async () => [{ start_s: 120.4 }, { start_s: 300 }]),
      runAsync: jest.fn(async (sql: string, ...args: unknown[]) => {
        if (sql.includes('INSERT OR REPLACE INTO chapter')) {
          inserted.push({ start: Number(args[1]), selected: Number(args[6]) });
        }
        return { changes: 1, lastInsertRowId: 1 };
      }),
    } as unknown as SQLiteDatabase;

    await saveChapters(
      db,
      10,
      [
        { start: 0, end: 120, title: 'Intro', imageUrl: null, url: null },
        { start: 120, end: 240, title: 'Middle', imageUrl: null, url: null },
        { start: 240, end: 305, title: 'Topic', imageUrl: null, url: null },
        { start: 305, end: null, title: 'Sponsor read', imageUrl: null, url: null },
      ],
      'json',
    );

    expect(inserted).toEqual([
      { start: 0, selected: 1 },
      { start: 120, selected: 0 }, // within 1s of 120.4
      { start: 240, selected: 1 }, // > 1s from 300
      { start: 305, selected: 0 }, // ad keyword
    ]);
  });

  it('attaches Basic auth when fetching chapters_url for a same-site private feed', async () => {
    mockGetSettings.mockResolvedValue({
      adSkip: true,
      adKeywords: [],
      privateFeeds: ['https://feeds.secret.org/rss.xml'],
    });
    mockGetFeedLogin.mockResolvedValue({ username: 'alice', password: 'pw' });
    mockFetchWithTimeout.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ chapters: [{ startTime: 0, title: 'One' }] }),
    });
    const db = {
      getFirstAsync: jest.fn(async (sql: string) => {
        if (sql.includes('FROM chapter')) return null;
        if (sql.includes('chapters_url')) {
          return {
            chapters_url: 'https://cdn.secret.org/ch.json',
            feed_url: 'https://feeds.secret.org/rss.xml',
          };
        }
        return { ad_skip_enabled: null };
      }),
      getAllAsync: jest.fn(async () => []),
      runAsync: jest.fn(async () => ({ changes: 1, lastInsertRowId: 1 })),
    } as unknown as SQLiteDatabase;

    await ensureChapters(db, 5);

    expect(mockFetchWithTimeout).toHaveBeenCalledWith(
      'https://cdn.secret.org/ch.json',
      { headers: { Authorization: 'Basic YWxpY2U6cHc=' } },
      30_000,
    );
  });

  it('omits Basic auth when chapters_url is on a different site', async () => {
    mockGetSettings.mockResolvedValue({
      adSkip: true,
      adKeywords: [],
      privateFeeds: ['https://feeds.secret.org/rss.xml'],
    });
    mockGetFeedLogin.mockResolvedValue({ username: 'alice', password: 'pw' });
    mockFetchWithTimeout.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ chapters: [{ startTime: 0, title: 'One' }] }),
    });
    const db = {
      getFirstAsync: jest.fn(async (sql: string) => {
        if (sql.includes('FROM chapter')) return null;
        if (sql.includes('chapters_url')) {
          return {
            chapters_url: 'https://other.example.com/ch.json',
            feed_url: 'https://feeds.secret.org/rss.xml',
          };
        }
        return { ad_skip_enabled: null };
      }),
      getAllAsync: jest.fn(async () => []),
      runAsync: jest.fn(async () => ({ changes: 1, lastInsertRowId: 1 })),
    } as unknown as SQLiteDatabase;

    await ensureChapters(db, 5);

    expect(mockFetchWithTimeout).toHaveBeenCalledWith(
      'https://other.example.com/ch.json',
      { headers: {} },
      30_000,
    );
  });
});
