import { getEpisode } from '@/db/library';
import { useDbQuery } from '@/db/use-db-query';
import { useSettings } from '@/db/use-settings';

/** Whether an episode is currently loaded in the player (without reading episode rows). */
export function useHasNowPlaying(): boolean {
  return (useSettings().data?.nowPlaying ?? null) != null;
}

/** The episode in the player, from the library (title, cover, podcast). */
export function useNowPlaying() {
  const id = useSettings().data?.nowPlaying ?? null;
  const query = useDbQuery(
    ['episode', 'episode_state', 'podcast'],
    async (db) => (id == null ? null : getEpisode(db, id)),
    [id],
  );
  return query.data ?? null;
}
