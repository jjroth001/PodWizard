import type { SQLiteDatabase } from 'expo-sqlite';

import { PlayerCore } from '@modules/player-core/src';
import { getSettings, setSetting } from '@/db/settings';

import {
  forgetFeedLogin,
  getFeedLogin,
  hostOf,
  sameSite,
  saveFeedLogin,
  shareWithPlayer,
  type FeedLogin,
} from './credentials';

type PlayerCoreAuth = {
  clearHostAuthorizations?: () => void;
  removeHostAuthorization?: (host: string) => void;
};

let queue: Promise<void> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Saves a private feed's sign-in and remembers that the feed is private. */
export function rememberFeedLogin(db: SQLiteDatabase, feedUrl: string, login: FeedLogin) {
  return enqueue(async () => {
    await saveFeedLogin(feedUrl, login);
    const { privateFeeds } = await getSettings(db);
    if (!privateFeeds.includes(feedUrl)) {
      await setSetting(db, 'privateFeeds', [...privateFeeds, feedUrl]);
    }
  });
}

export function forgetPrivateFeed(db: SQLiteDatabase, feedUrl: string) {
  return enqueue(async () => {
    await forgetFeedLogin(feedUrl);
    const { privateFeeds } = await getSettings(db);
    await setSetting(
      db,
      'privateFeeds',
      privateFeeds.filter((u) => u !== feedUrl),
    );
    const host = hostOf(feedUrl);
    if (host) (PlayerCore as PlayerCoreAuth | null)?.removeHostAuthorization?.(host);
    await syncPrivateLogins(db);
  });
}

/**
 * Hands the player and downloader the sign-ins they need: each private feed's own host and the
 * hosts its episodes are served from. Run when Pod Wizard opens and after feeds are checked.
 */
export async function syncPrivateLogins(db: SQLiteDatabase) {
  (PlayerCore as PlayerCoreAuth | null)?.clearHostAuthorizations?.();
  const { privateFeeds } = await getSettings(db);
  for (const feedUrl of privateFeeds) {
    const login = await getFeedLogin(feedUrl);
    if (!login) continue;
    const episodes = await db.getAllAsync<{ enclosure_url: string }>(
      `SELECT e.enclosure_url FROM episode e JOIN podcast p ON p.id = e.podcast_id
       WHERE p.feed_url = ? ORDER BY e.pub_date DESC LIMIT 1000`,
      feedUrl,
    );
    // Only the feed's own site gets the sign-in: episodes served from another company's
    // hosting (shared by many podcasts) must never receive it.
    const seenHosts = new Set<string>();
    const sameSiteEpisodes: string[] = [];
    for (const { enclosure_url } of episodes) {
      if (!sameSite(feedUrl, enclosure_url)) continue;
      const host = hostOf(enclosure_url);
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      sameSiteEpisodes.push(enclosure_url);
    }
    shareWithPlayer([feedUrl, ...sameSiteEpisodes], login);
  }
}
