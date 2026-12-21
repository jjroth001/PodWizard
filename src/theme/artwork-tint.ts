import { useEffect, useState } from 'react';

import { PlayerCore } from '@modules/player-core/src';
import { DEFAULT_SETTINGS } from '@/db/settings';
import { useSettings } from '@/db/use-settings';

import { useTheme } from './theme-provider';

const cache = new Map<string, string | null>();

function parseRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * Keeps bright covers from washing out dark themes and near-black covers from darkening Paper
 * past readable secondary-text contrast.
 */
function clampForTheme(hex: string, dark: boolean): string {
  const [r, g, b] = parseRgb(hex);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (dark) {
    if (luma <= 95) return hex;
    const scale = 95 / luma;
    return toHex(r * scale, g * scale, b * scale);
  }
  if (luma >= 85) return hex;
  const t = (85 - luma) / (255 - luma);
  return toHex(r + t * (255 - r), g + t * (255 - g), b + t * (255 - b));
}

function mix(a: string, b: string, amount: number): string {
  const [x, y] = [parseRgb(a), parseRgb(b)];
  return toHex(
    x[0] * amount + y[0] * (1 - amount),
    x[1] * amount + y[1] * (1 - amount),
    x[2] * amount + y[2] * (1 - amount),
  );
}

/**
 * A background tint taken from the cover art: always in Midnight, and in the other themes when
 * "Tint from cover art" is on. Softened toward the page colour so text stays readable.
 */
export function useArtworkTint(url: string | null | undefined): string | null {
  const theme = useTheme();
  const settings = useSettings().data ?? DEFAULT_SETTINGS;
  const enabled = theme.name === 'midnight' || settings.tintFromArtwork;
  // The colour fetched for this cover, kept in state so the screen redraws when it arrives
  // (React Compiler would otherwise keep the first read of the module-level cache).
  const [fetched, setFetched] = useState<{ url: string; color: string | null } | null>(null);
  const color = !url ? null : fetched?.url === url ? fetched.color : (cache.get(url) ?? null);

  useEffect(() => {
    if (!enabled || !url || !PlayerCore || cache.has(url)) return;
    let live = true;
    PlayerCore.artworkColor(url).then(
      (c) => {
        cache.set(url, c);
        if (live) setFetched({ url, color: c });
      },
      () => cache.set(url, null),
    );
    return () => {
      live = false;
    };
  }, [enabled, url]);

  if (
    !enabled ||
    !color ||
    !/^#[0-9a-f]{6}$/i.test(color) ||
    !/^#[0-9a-f]{6}$/i.test(theme.background)
  ) {
    return null;
  }
  return mix(clampForTheme(color, theme.dark), theme.background, theme.dark ? 0.55 : 0.22);
}
