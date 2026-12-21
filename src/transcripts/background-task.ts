import { openDatabaseAsync } from 'expo-sqlite';
import { DeviceEventEmitter } from 'react-native';

import { PlayerCore } from '@modules/player-core/src';
import { cancelRepeatedAds, detectRepeatedAds } from '@/ads/repeats';
import { migrateDbIfNeeded } from '@/db/migrations';
import { getSettings } from '@/db/settings';

import { runAutoTranscribe } from './auto';
import { cancelTranscription } from './whisper';

type PlayerCoreAuto = { setAutoTranscribeAlways?: (always: boolean) => void };

/**
 * Runs from the charging worker (modules/player-core TranscribeWorker), usually with Pod Wizard
 * closed: fingerprints downloads for repeated-ad detection, then transcribes (if set to "any
 * time"). Returns when done; the worker asks it to stop (CasterStopTranscribe) on unplugging.
 */
export async function backgroundTranscribeTask(): Promise<void> {
  const db = await openDatabaseAsync('caster.db');
  const stop = DeviceEventEmitter.addListener('CasterStopTranscribe', () => {
    cancelTranscription();
    cancelRepeatedAds();
  });
  try {
    await migrateDbIfNeeded(db);
    const settings = await getSettings(db);
    if (settings.autoTranscribe !== 'always') {
      PlayerCore?.setTranscribePending(0);
      (PlayerCore as PlayerCoreAuto | null)?.setAutoTranscribeAlways?.(false);
    }
    // Fingerprints first: quick, and they make ad skipping better for every episode.
    await detectRepeatedAds(db);
    if (settings.autoTranscribe === 'always') await runAutoTranscribe(db);
  } finally {
    stop.remove();
    await db.closeAsync().catch(() => {});
  }
}
