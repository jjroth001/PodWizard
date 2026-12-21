import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { PlayerCore } from '@modules/player-core/src';
import { useTheme } from '@/theme/theme-provider';

const PLACEHOLDER_COLORS = [
  '#5E8C61',
  '#3B4BA8',
  '#C9773A',
  '#3F8CA0',
  '#B8566B',
  '#6E6A64',
  '#6A52A8',
  '#9C8A3A',
];

function colorFor(title: string) {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) | 0;
  return PLACEHOLDER_COLORS[Math.abs(h) % PLACEHOLDER_COLORS.length];
}

type Props = {
  uri: string | null | undefined;
  title: string;
  size: number;
  radius?: number;
  /** The quiet tile shown while the cover loads, where the theme's own wouldn't suit what's behind. */
  loadingColor?: string;
  style?: StyleProp<ViewStyle>;
};

/** Covers drawn at most this big use the small cached copy instead of the full image. */
const THUMBNAIL_MAX = 220;

/** How long a cover that has to be fetched takes to fade in over its loading tile. */
const FADE_MS = 200;

const MAX_CACHE = 1000;

/**
 * Covers that have been on screen since the app opened. Those are in memory, or a quick read
 * away, so the next time one appears it's drawn at once instead of fading in again.
 */
const displayed = new Set<string>();

type SavedCover = { saved: boolean; color?: string };
const NOT_SAVED: SavedCover = { saved: false };

/** What's known about covers on the phone, once it can't change (saved, colour worked out). */
const savedCovers = new Map<string, SavedCover>();

function markDisplayed(uri: string) {
  if (displayed.has(uri)) return;
  if (displayed.size >= MAX_CACHE) {
    const oldest = displayed.values().next().value;
    if (oldest !== undefined) displayed.delete(oldest);
  }
  displayed.add(uri);
}

function rememberSavedCover(uri: string, cover: SavedCover) {
  if (savedCovers.has(uri)) return;
  if (savedCovers.size >= MAX_CACHE) {
    const oldest = savedCovers.keys().next().value;
    if (oldest !== undefined) savedCovers.delete(oldest);
  }
  savedCovers.set(uri, cover);
}

/** Whether a cover's small copy is on the phone, and the colour the cover reads as. */
function savedCover(uri: string): SavedCover {
  const known = savedCovers.get(uri);
  if (known) return known;
  const cover = PlayerCore?.artworkSaved(uri) ?? NOT_SAVED;
  if (cover.saved && cover.color) rememberSavedCover(uri, cover);
  return cover;
}

/**
 * A podcast or episode cover. While it loads there's a plain tile in the cover's own colour,
 * which the cover fades in over; a cover the app hasn't saved yet gets a quiet tile a shade off
 * the background instead. A cover already on the phone (every show you follow, after the first
 * time) appears straight away. The coloured tile with the show's first letter is kept for shows
 * with no cover, or one that can't be loaded.
 * Feeds often supply huge covers (thousands of pixels); lists use a small copy the app keeps.
 */
export function Artwork({
  uri,
  title,
  size,
  radius = Math.round(size * 0.12),
  loadingColor,
  style,
}: Props) {
  const theme = useTheme();
  // Failed image URLs for the current `uri` (tracks both the full cover and any thumbnail
  // fallback so persistent players never get stuck on a prior episode's error or loop).
  const [failed, setFailed] = useState<{ uri: string; urls: string[] } | null>(null);
  // Cover info kept in state + refreshed via effect on `uri` so React Compiler doesn't freeze a
  // stale cache miss on mounted Artwork components.
  const [coverState, setCoverState] = useState<{ uri: string; cover: SavedCover } | null>(() =>
    uri ? { uri, cover: savedCover(uri) } : null,
  );

  useEffect(() => {
    if (!uri) return;
    let live = true;
    Promise.resolve().then(() => {
      if (!live) return;
      const next = savedCover(uri);
      setCoverState((prev) =>
        prev?.uri === uri && prev.cover.saved === next.saved && prev.cover.color === next.color
          ? prev
          : { uri, cover: next },
      );
    });
    return () => {
      live = false;
    };
  }, [uri]);

  const cover = !uri ? NOT_SAVED : coverState?.uri === uri ? coverState.cover : savedCover(uri);
  const thumbSource = uri && PlayerCore ? PlayerCore.artworkThumbnail(uri) : null;
  const small = !!uri && size <= THUMBNAIL_MAX && !!PlayerCore;
  const primary = small ? (thumbSource ?? uri) : uri;
  const failedUrls = uri && failed?.uri === uri ? failed.urls : [];
  const canFallbackToThumb =
    !small && !!uri && /^https?:\/\//i.test(uri) && !!thumbSource && thumbSource !== uri;
  const source = !uri
    ? null
    : primary && !failedUrls.includes(primary)
      ? primary
      : canFallbackToThumb && !failedUrls.includes(thumbSource)
        ? thumbSource
        : null;
  const showImage = !!source;
  const fadeMs =
    !source || displayed.has(source) || (!!uri && displayed.has(uri)) || cover.saved ? 0 : FADE_MS;

  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: showImage
            ? (cover.color ?? loadingColor ?? theme.element)
            : colorFor(title),
        },
        styles.clip,
        style,
      ]}>
      {showImage ? (
        <Image
          source={{ uri: source }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={fadeMs}
          cachePolicy="memory-disk"
          recyclingKey={source}
          onDisplay={() => {
            markDisplayed(source);
            if (uri && !cover.saved) {
              const fresh = savedCover(uri);
              if (fresh.saved) setCoverState({ uri, cover: fresh });
            }
          }}
          onError={() => {
            if (!uri) return;
            setFailed((prev) => ({
              uri,
              urls: prev?.uri === uri ? [...prev.urls, source] : [source],
            }));
          }}
          accessibilityIgnoresInvertColors
        />
      ) : (
        <Text style={[styles.letter, { fontSize: size * 0.42 }]}>
          {title.trim().charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  letter: { color: 'rgba(255,255,255,0.75)', fontWeight: '700' },
});
