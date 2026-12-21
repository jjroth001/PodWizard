import type { HeadsetAction } from '@modules/player-core/src';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';

import { NavRow, PickerRow, RowDivider } from '@/components/picker-row';
import {
  Row,
  Section,
  SettingsPage,
  settingsStyles,
  Toggle,
  useSettingsEditor,
} from '@/components/settings-ui';
import { showCustomSheet } from '@/components/sheet';
import { SpeedSlider } from '@/components/speed-slider';
import { Txt } from '@/components/text';
import { getEpisode, getPodcastSettings } from '@/db/library';
import { getSettings, setSetting } from '@/db/settings';
import { speedLabel } from '@/lib/format';
import { engine, type TrimSilence } from '@/player/engine';

const HEADSET_OPTIONS: { value: HeadsetAction; label: string }[] = [
  { value: 'skipForward', label: 'Skip forward' },
  { value: 'skipBack', label: 'Skip back' },
  { value: 'nextChapter', label: 'Next chapter' },
  { value: 'bookmark', label: 'Bookmark' },
  { value: 'none', label: 'Nothing' },
];

const seconds = (values: number[]) => values.map((v) => ({ value: v, label: `${v} seconds` }));

function DefaultSpeedSheet({ initial, max }: { initial: number; max: number }) {
  const db = useSQLiteContext();
  const [speed, setSpeed] = useState(initial);

  const onChange = (v: number) => {
    setSpeed(v);
    void (async () => {
      await setSetting(db, 'speed', v);
      const latest = await getSettings(db);
      const ep = latest.nowPlaying != null ? await getEpisode(db, latest.nowPlaying) : null;
      const own = ep ? await getPodcastSettings(db, ep.podcast_id) : null;
      if (own?.speed == null) await engine.setSpeed(v);
    })();
  };

  return <SpeedSlider value={speed} max={max} onChange={onChange} />;
}

export default function PlaybackSettings() {
  const { db, s, set, setPlayback } = useSettingsEditor();
  const basic = engine.kind === 'basic';

  const updateTrimSilence = async (v: TrimSilence) => {
    await setSetting(db, 'trimSilence', v);
    const latest = await getSettings(db);
    const ep = latest.nowPlaying != null ? await getEpisode(db, latest.nowPlaying) : null;
    const own = ep ? await getPodcastSettings(db, ep.podcast_id) : null;
    if (own?.trim_silence == null) await engine.setTrimSilence(v);
  };

  const updateVolumeBoost = async (v: boolean) => {
    await setSetting(db, 'volumeBoost', v);
    const latest = await getSettings(db);
    const ep = latest.nowPlaying != null ? await getEpisode(db, latest.nowPlaying) : null;
    const own = ep ? await getPodcastSettings(db, ep.podcast_id) : null;
    if (own?.volume_boost == null) await engine.setVolumeBoost(v);
  };

  return (
    <SettingsPage title="Playback">
      <Section title="Defaults">
        <NavRow
          label="Playback speed"
          value={speedLabel(s.speed)}
          onPress={() =>
            showCustomSheet({
              title: 'Playback speed',
              message: basic ? 'Up to 2× in Expo Go.' : undefined,
              content: <DefaultSpeedSheet initial={s.speed} max={basic ? 2 : 3} />,
            })
          }
        />
        {!basic && (
          <>
            <RowDivider />
            <PickerRow
              label="Trim silence"
              options={[
                { value: 'off' as const, label: 'Off' },
                { value: 'mild' as const, label: 'Mild' },
                { value: 'aggressive' as const, label: 'Strong' },
              ]}
              value={s.trimSilence}
              onChange={(v) => void updateTrimSilence(v)}
            />
            <RowDivider />
            <Row label="Volume boost">
              <Toggle value={s.volumeBoost} onChange={(v) => void updateVolumeBoost(v)} />
            </Row>
          </>
        )}
      </Section>

      <Section title="Skipping">
        <PickerRow
          label="Skip back"
          options={seconds([5, 10, 15, 30])}
          value={s.skipBackS}
          onChange={setPlayback('skipBackS')}
        />
        <RowDivider />
        <PickerRow
          label="Skip forward"
          options={seconds([10, 15, 30, 45, 60])}
          value={s.skipForwardS}
          onChange={setPlayback('skipForwardS')}
        />
      </Section>

      <Section title="Up Next">
        <Row label="Play Up Next automatically" hint="When an episode ends, start the next one">
          <Toggle value={s.autoPlayNext} onChange={set('autoPlayNext')} />
        </Row>
        <RowDivider />
        <PickerRow
          label="Up Next limit"
          hint="Podcasts set to add new episodes stop once Up Next has this many (each podcast’s settings)"
          options={[10, 25, 50, 100].map((n) => ({ value: n, label: `${n} episodes` }))}
          value={s.upNextLimit}
          onChange={set('upNextLimit')}
        />
      </Section>

      {engine.kind === 'native' && (
        <Section title="Headphone buttons">
          <PickerRow
            label="Double-press"
            hint="One press always plays or pauses"
            options={HEADSET_OPTIONS}
            value={s.headsetDouble}
            onChange={setPlayback('headsetDouble')}
          />
          <RowDivider />
          <PickerRow
            label="Triple-press"
            options={HEADSET_OPTIONS}
            value={s.headsetTriple}
            onChange={setPlayback('headsetTriple')}
          />
        </Section>
      )}

      {engine.kind === 'native' && (
        <Section title="Sleep timer">
          <Row
            label="Shake to add 5 minutes"
            hint="In the timer’s last minute, shake the phone to keep listening a little longer">
            <Toggle value={s.shakeToExtend} onChange={setPlayback('shakeToExtend')} />
          </Row>
        </Section>
      )}

      <Section title="Bookmarks">
        <Row label="Smart bookmarks" hint="With a transcript, bookmarks keep what was just said">
          <Toggle value={s.smartBookmarks} onChange={set('smartBookmarks')} />
        </Row>
      </Section>

      {engine.kind === 'basic' && (
        <Txt variant="small" secondary style={settingsStyles.note}>
          Running in Expo Go: trim silence, volume boost, headphone buttons and background playback
          need the installed app.
        </Txt>
      )}
    </SettingsPage>
  );
}
