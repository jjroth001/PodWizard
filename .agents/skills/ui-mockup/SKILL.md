---
name: ui-mockup
description: >-
  Create and present visual UI mockups for Pod Wizard screen changes as viewable
  Antigravity artifacts or interactive HTML pages rather than raw file paths.
  Use before implementing significant visual or layout changes in Pod Wizard.
---

# Visual UI Mockups for Pod Wizard

Because `expo-sqlite`'s web worker prevents running a standard Expo web preview and Pod Wizard is designed visually before coding, present visual proposals so the user can see them directly—never just as a local file path.

## Steps
1. **Plan first:** Check `.agents/rules/podwizard.md` and `src/theme/themes.ts` so the mockup uses Pod Wizard's actual design language:
   - **Paper** (light `#F6F1EA`, terracotta `#B04730`, serif titles, flat tab bar), **Dusk** (dark gradient `#1D2547`→`#1A3350`→`#123F48`, apricot `#F2B880`, serif titles, floating pill tab bar), and **Midnight** (OLED `#000000`, mint `#8FD3B0`, flat tab bar), with at least 4.5:1 text contrast.
   - Phosphor vector icons (never emoji; no faint square behind plus/cross/tick/dots).
   - Respect approved layout decisions: non-scrolling full player (cover fills remaining space, Up Next + count in top bar, one-word labels, 44 px scrubber hit target), single-list Up Next with drag handles and no row `×`, and simplified Podcasts header (`+` and `View`).
2. **Render & present visually:**
   - **Preferred for interactive/screen comparisons:** Use Antigravity's `generative_ui` skill to show an interactive, phone-framed HTML/SVG preview right in chat (supporting Paper/Dusk/Midnight theme switching or before/after toggles).
   - **For static PNG renders (e.g., via `@resvg/resvg-js` in a scratch folder):** Copy the rendered `.png` into the conversation's artifact directory and embed it in a user-facing Markdown artifact (`![Caption](/absolute/artifact/path.png)`) with a carousel if comparing options.
3. **Never** hand the user only a scratchpad file path or rely on launching a local viewer command.
4. Wait for the user's visual approval before editing app screens.
