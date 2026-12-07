# Custom Physical SFX Samples (`/public/sfx/`)

All UI sound effects currently run through the zero-dependency Web Audio physical-modeling Foley engine in `src/lib/sound.ts`.

To replace any synthesized cue with a real recorded audio file (`.mp3`, `.ogg`, or `.wav`):

1. Drop the trimmed, normalized audio file into this folder (keep files short and lightweight, ideally under `40 KB` each at `44.1 kHz` mono MP3/OGG).
2. Add the cue path to `SAMPLE_FILES` in `src/lib/sound.ts`, for example:

```ts
const SAMPLE_FILES: Partial<Record<SfxCue, string>> = {
  'cd-load': '/sfx/cd-load.mp3',
  'cd-dock': '/sfx/cd-dock.mp3',
  'cd-return': '/sfx/cd-return.mp3',
  'shutter-open': '/sfx/shutter-open.mp3',
  'film-advance-next': '/sfx/film-advance.mp3',
  'projector-open': '/sfx/projector-open.mp3',
};
```

Any cue not listed in `SAMPLE_FILES` (or if a file fails to load) automatically uses the built-in physical Foley synthesizer with zero console errors.
