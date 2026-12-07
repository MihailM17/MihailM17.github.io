// ============================================================================
// Site Sound Engine: Physical Foley Web Audio Engine + Optional Sample Loader
// + Warm Sunlit Cinema Ambient Soundscape
//
// Zero external audio dependencies (replaces uisfx).
// Persists cleanly across Astro ClientRouter transitions via window.__SITE_SOUND__.
//
// Hybrid architecture:
// - Every interaction cue has a handcrafted Web Audio physical-modeling Foley voice
//   inspired by CD players, 35mm cameras/projectors, tactile switches, and retro gear.
// - Drop real recorded .mp3/.wav/.ogg samples into /public/sfx/ and register them in
//   SAMPLE_FILES below to override any cue with a real recording automatically.
// ============================================================================

type Listener = (droneActive: boolean) => void;

export type SfxCue =
  | 'cd-load'
  | 'cd-dock'
  | 'cd-return'
  | 'cd-spine-tick'
  | 'cd-shelf-next'
  | 'cd-shelf-prev'
  | 'film-advance-next'
  | 'film-advance-prev'
  | 'shutter-open'
  | 'shutter-close'
  | 'slide-next'
  | 'slide-prev'
  | 'projector-open'
  | 'projector-close'
  | 'menu-open'
  | 'menu-close'
  | 'switch-filter'
  | 'retro-copy'
  | 'retro-send'
  | 'retro-success'
  | 'retro-error'
  | 'toggle-on'
  | 'toggle-off';

type VoiceGroup = 'cd-mech' | 'film' | 'modal' | 'nav' | 'switch' | 'feedback' | 'hover';

interface CueConfig {
  group: VoiceGroup;
  cooldownMs: number;
  volume: number;
}

// Register recorded files dropped into /public/sfx/ here (e.g. 'cd-dock': '/sfx/cd-dock.mp3').
// Kept empty by default so the browser never logs 404s before files are added.
const SAMPLE_FILES: Partial<Record<SfxCue, string>> = {};

const CUE_CONFIG: Record<SfxCue, CueConfig> = {
  'cd-load':           { group: 'cd-mech',  cooldownMs: 90,  volume: 0.72 },
  'cd-dock':           { group: 'cd-mech',  cooldownMs: 70,  volume: 0.78 },
  'cd-return':         { group: 'cd-mech',  cooldownMs: 90,  volume: 0.68 },
  'cd-spine-tick':     { group: 'hover',    cooldownMs: 110, volume: 0.30 },
  'cd-shelf-next':     { group: 'cd-mech',  cooldownMs: 100, volume: 0.88 },
  'cd-shelf-prev':     { group: 'cd-mech',  cooldownMs: 100, volume: 0.88 },
  'film-advance-next': { group: 'film',     cooldownMs: 90,  volume: 0.66 },
  'film-advance-prev': { group: 'film',     cooldownMs: 90,  volume: 0.66 },
  'shutter-open':      { group: 'modal',    cooldownMs: 120, volume: 0.72 },
  'shutter-close':     { group: 'modal',    cooldownMs: 120, volume: 0.56 },
  'slide-next':        { group: 'film',     cooldownMs: 75,  volume: 0.60 },
  'slide-prev':        { group: 'film',     cooldownMs: 75,  volume: 0.60 },
  'projector-open':    { group: 'modal',    cooldownMs: 140, volume: 0.70 },
  'projector-close':   { group: 'modal',    cooldownMs: 120, volume: 0.56 },
  'menu-open':         { group: 'nav',      cooldownMs: 110, volume: 0.54 },
  'menu-close':        { group: 'nav',      cooldownMs: 110, volume: 0.50 },
  'switch-filter':     { group: 'switch',   cooldownMs: 65,  volume: 0.58 },
  'retro-copy':        { group: 'feedback', cooldownMs: 120, volume: 0.52 },
  'retro-send':        { group: 'feedback', cooldownMs: 220, volume: 0.60 },
  'retro-success':     { group: 'feedback', cooldownMs: 200, volume: 0.56 },
  'retro-error':       { group: 'feedback', cooldownMs: 220, volume: 0.58 },
  'toggle-on':         { group: 'switch',   cooldownMs: 120, volume: 0.54 },
  'toggle-off':        { group: 'switch',   cooldownMs: 120, volume: 0.48 },
};

class SiteSoundEngine {
  // Shared Web Audio context + warm SFX bus
  private ctx: AudioContext | null = null;
  private sfxMaster: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private sfxMuted = false;

  // Cooldown, anti-overlap voice choking, and hover deduplication
  private lastPlayedAt = new Map<SfxCue, number>();
  private activeGroupStops = new Map<VoiceGroup, () => void>();
  private lastHoverTarget: WeakRef<Element> | null = null;

  // Optional decoded AudioBuffer cache for real files in /public/sfx/
  private sampleCache = new Map<SfxCue, AudioBuffer>();
  private samplePending = new Map<SfxCue, Promise<AudioBuffer | null>>();

  // Warm sunlit cinema ambient soundscape nodes
  private droneMaster: GainNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private chimeInput: GainNode | null = null;
  private chimeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNoteIdx = -1;
  private droneActive = false;
  private tabDucking = false;
  private videoDucking = false;
  private listeners = new Set<Listener>();
  private visibilityBound = false;

  // --------------------------------------------------------------------------
  // Context & Master Bus Setup (strictly lazy on user interaction)
  // --------------------------------------------------------------------------
  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.sfxMaster && this.ctx) {
      const master = this.ctx.createGain();
      master.gain.value = 1.05;

      // Gentle warm analog ceiling + transparent limiter for crisp, punchy Foley without clipping
      const warmth = this.ctx.createBiquadFilter();
      warmth.type = 'lowpass';
      warmth.frequency.value = 7400;
      warmth.Q.value = 0.5;

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -8;
      limiter.knee.value = 12;
      limiter.ratio.value = 4;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      master.connect(warmth);
      warmth.connect(limiter);
      limiter.connect(this.ctx.destination);
      this.sfxMaster = master;
    }
    if (!this.noiseBuffer && this.ctx) {
      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }
    return this.ctx;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 1.2);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    // Warm pink-tinted noise for realistic polycarbonate, shutter, and tape textures
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 1.6));
    }
    return buf;
  }

  // Optional SFX mute control (ambient audio keeps its own dedicated toggle)
  isSfxMuted() {
    return this.sfxMuted;
  }

  setSfxMuted(muted: boolean) {
    this.sfxMuted = muted;
  }

  // --------------------------------------------------------------------------
  // Hybrid Sample Loader (plays /public/sfx/*.mp3 when configured in SAMPLE_FILES)
  // --------------------------------------------------------------------------
  private loadSample(cue: SfxCue, ctx: AudioContext): Promise<AudioBuffer | null> {
    const cached = this.sampleCache.get(cue);
    if (cached) return Promise.resolve(cached);

    const url = SAMPLE_FILES[cue];
    if (!url) return Promise.resolve(null);

    const pending = this.samplePending.get(cue);
    if (pending) return pending;

    const req = fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((ab) => (ab ? ctx.decodeAudioData(ab) : null))
      .then((decoded) => {
        if (decoded) this.sampleCache.set(cue, decoded);
        this.samplePending.delete(cue);
        return decoded;
      })
      .catch(() => {
        this.samplePending.delete(cue);
        return null;
      });

    this.samplePending.set(cue, req);
    return req;
  }

  private playBuffer(
    ctx: AudioContext,
    dest: AudioNode,
    buffer: AudioBuffer,
    volume: number,
    playbackRate = 1,
  ): () => void {
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = playbackRate;
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(dest);
    src.start();
    return () => {
      try {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0.0001, now + 0.025);
        src.stop(now + 0.03);
      } catch {}
    };
  }

  // --------------------------------------------------------------------------
  // Core Playback Dispatcher (cooldown + anti-overlap choking + sample/Foley)
  // --------------------------------------------------------------------------
  playCue(cue: SfxCue, volumeScale = 1) {
    if (typeof window === 'undefined' || this.sfxMuted) return;

    const cfg = CUE_CONFIG[cue];
    const nowMs = performance.now();
    const prevMs = this.lastPlayedAt.get(cue) ?? 0;
    if (nowMs - prevMs < cfg.cooldownMs) return;
    this.lastPlayedAt.set(cue, nowMs);

    const ctx = this.ensureContext();
    if (!ctx || !this.sfxMaster) return;

    // Choke any active sound in the same physical voice group to prevent muddy overlap
    const stopPrev = this.activeGroupStops.get(cfg.group);
    if (stopPrev) {
      stopPrev();
      this.activeGroupStops.delete(cfg.group);
    }

    const vol = Math.min(0.95, cfg.volume * volumeScale);
    const cachedSample = this.sampleCache.get(cue);
    if (cachedSample) {
      const rate = 0.98 + Math.random() * 0.04; // tiny organic mechanical variation
      const stopper = this.playBuffer(ctx, this.sfxMaster, cachedSample, vol, rate);
      this.activeGroupStops.set(cfg.group, stopper);
      return;
    }

    // Trigger background sample load for next play if configured in SAMPLE_FILES
    if (SAMPLE_FILES[cue]) {
      this.loadSample(cue, ctx);
    }

    // Synthesize handcrafted physical Foley immediately with zero latency
    const stopper = this.renderFoley(ctx, this.sfxMaster, cue, vol);
    if (stopper) {
      this.activeGroupStops.set(cfg.group, stopper);
    }
  }

  // --------------------------------------------------------------------------
  // Physical-Modeling Foley Primitives
  // --------------------------------------------------------------------------
  private noiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    opts: {
      delay?: number;
      duration: number;
      freq: number;
      freqEnd?: number;
      q?: number;
      type?: BiquadFilterType;
      gain: number;
      attack?: number;
    },
  ) {
    if (!this.noiseBuffer) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.96 + Math.random() * 0.08;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.type ?? 'bandpass';
    filter.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd) {
      filter.frequency.exponentialRampToValueAtTime(opts.freqEnd, t0 + opts.duration);
    }
    filter.Q.value = opts.q ?? 2.2;

    const env = ctx.createGain();
    const atk = opts.attack ?? 0.0025;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(opts.gain, t0 + atk);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);

    src.connect(filter);
    filter.connect(env);
    env.connect(dest);

    const offset = Math.random() * Math.max(0.05, this.noiseBuffer.duration - opts.duration - 0.05);
    src.start(t0, offset, opts.duration + 0.02);
  }

  private bodyTone(
    ctx: AudioContext,
    dest: AudioNode,
    opts: {
      delay?: number;
      duration: number;
      freq: number;
      freqEnd?: number;
      type?: OscillatorType;
      gain: number;
      attack?: number;
    },
  ) {
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? 'triangle';
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd) {
      osc.frequency.exponentialRampToValueAtTime(opts.freqEnd, t0 + opts.duration);
    }

    const env = ctx.createGain();
    const atk = opts.attack ?? 0.002;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(opts.gain, t0 + atk);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.duration);

    osc.connect(env);
    env.connect(dest);
    osc.start(t0);
    osc.stop(t0 + opts.duration + 0.015);
  }

  private renderFoley(ctx: AudioContext, dest: AudioNode, cue: SfxCue, vol: number): () => void {
    const voiceBus = ctx.createGain();
    voiceBus.gain.value = vol;
    voiceBus.connect(dest);

    const pitchVar = 0.98 + Math.random() * 0.04;

    switch (cue) {
      // CD Player: jewel case unlatches from rack + velvety motorized tray glide
      case 'cd-load':
        this.noiseBurst(ctx, voiceBus, { duration: 0.018, freq: 1850 * pitchVar, q: 2.8, gain: 0.55 });
        this.bodyTone(ctx, voiceBus, { duration: 0.032, freq: 340 * pitchVar, freqEnd: 170, gain: 0.35 });
        this.noiseBurst(ctx, voiceBus, {
          delay: 0.02,
          duration: 0.16,
          freq: 420,
          freqEnd: 740,
          q: 1.8,
          gain: 0.22,
          attack: 0.03,
        });
        this.bodyTone(ctx, voiceBus, {
          delay: 0.025,
          duration: 0.14,
          freq: 130,
          freqEnd: 185,
          type: 'sine',
          gain: 0.12,
          attack: 0.03,
        });
        break;

      // CD Player: crisp spindle-hub snap + whisper-quiet optical disc spin-up
      case 'cd-dock':
        this.bodyTone(ctx, voiceBus, { duration: 0.035, freq: 270 * pitchVar, freqEnd: 115, gain: 0.65 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.016, freq: 2450 * pitchVar, q: 3.2, gain: 0.6 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.022, duration: 0.014, freq: 3100 * pitchVar, q: 3.8, gain: 0.42 });
        // Subtle optical spindle spin-up breath
        this.noiseBurst(ctx, voiceBus, {
          delay: 0.045,
          duration: 0.24,
          freq: 260,
          freqEnd: 880,
          q: 4.5,
          gain: 0.16,
          attack: 0.05,
        });
        this.bodyTone(ctx, voiceBus, {
          delay: 0.05,
          duration: 0.22,
          freq: 165,
          freqEnd: 310,
          type: 'sine',
          gain: 0.08,
          attack: 0.06,
        });
        break;

      // CD Player: reverse eject slide + hollow jewel-case seat in shelf
      case 'cd-return':
        this.noiseBurst(ctx, voiceBus, { duration: 0.015, freq: 1450 * pitchVar, q: 2.4, gain: 0.45 });
        this.noiseBurst(ctx, voiceBus, {
          delay: 0.015,
          duration: 0.13,
          freq: 660,
          freqEnd: 320,
          q: 1.9,
          gain: 0.2,
          attack: 0.02,
        });
        this.bodyTone(ctx, voiceBus, { delay: 0.11, duration: 0.04, freq: 210 * pitchVar, freqEnd: 105, gain: 0.45 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.115, duration: 0.018, freq: 1200, q: 2.2, gain: 0.35 });
        break;

      // Ultra-subtle polycarbonate jewel-case edge tick on hover
      case 'cd-spine-tick':
        this.noiseBurst(ctx, voiceBus, { duration: 0.011, freq: 2900 * pitchVar, q: 4.2, gain: 0.45, attack: 0.001 });
        this.bodyTone(ctx, voiceBus, { duration: 0.014, freq: 520 * pitchVar, freqEnd: 290, gain: 0.22 });
        break;

      // CD Rack shelf wave switcher (directional mechanical detent + subtle cascade ticks)
      case 'cd-shelf-next':
      case 'cd-shelf-prev': {
        const up = cue === 'cd-shelf-next';
        const base = up ? 1650 : 1280;
        this.bodyTone(ctx, voiceBus, { duration: 0.028, freq: up ? 310 : 250, freqEnd: 140, gain: 0.48 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.018, freq: base * pitchVar, q: 3.0, gain: 0.55 });
        // 3 cascading spine clicks echoing the wave transition
        [0.045, 0.082, 0.118].forEach((d, idx) => {
          this.noiseBurst(ctx, voiceBus, {
            delay: d,
            duration: 0.013,
            freq: (base + (up ? idx * 140 : -idx * 110)) * pitchVar,
            q: 3.4,
            gain: 0.36 - idx * 0.05,
          });
        });
        break;
      }

      // 35mm Film Strip: crisp sprocket transport pawl ratchet
      case 'film-advance-next':
      case 'film-advance-prev': {
        const fwd = cue === 'film-advance-next';
        const fBase = fwd ? 2400 : 1850;
        [0, 0.024, 0.048].forEach((d, idx) => {
          this.noiseBurst(ctx, voiceBus, {
            delay: d,
            duration: 0.014,
            freq: (fBase + idx * (fwd ? 120 : -90)) * pitchVar,
            q: 3.4,
            gain: idx === 1 ? 0.52 : 0.34,
          });
          this.bodyTone(ctx, voiceBus, {
            delay: d,
            duration: 0.018,
            freq: (fwd ? 460 : 380) * pitchVar,
            freqEnd: 220,
            gain: 0.22,
          });
        });
        break;
      }

      // 35mm SLR Camera Shutter: mirror thump + crisp metallic curtain snap
      case 'shutter-open':
        this.bodyTone(ctx, voiceBus, { duration: 0.026, freq: 310 * pitchVar, freqEnd: 110, gain: 0.62 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.012, freq: 1900, q: 2.4, gain: 0.45 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.028, duration: 0.015, freq: 3600 * pitchVar, q: 3.8, gain: 0.72 });
        this.bodyTone(ctx, voiceBus, { delay: 0.028, duration: 0.018, freq: 620, freqEnd: 260, gain: 0.3 });
        break;

      // Lightbox close: soft darkroom frame settle
      case 'shutter-close':
        this.bodyTone(ctx, voiceBus, { duration: 0.028, freq: 240 * pitchVar, freqEnd: 120, gain: 0.45 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.018, freq: 1150, q: 2.0, gain: 0.38 });
        break;

      // Lightbox prev/next still: slide-carousel advance detent
      case 'slide-next':
      case 'slide-prev': {
        const fwd = cue === 'slide-next';
        this.noiseBurst(ctx, voiceBus, {
          duration: 0.015,
          freq: (fwd ? 2100 : 1650) * pitchVar,
          q: 3.0,
          gain: 0.55,
        });
        this.bodyTone(ctx, voiceBus, {
          delay: 0.022,
          duration: 0.026,
          freq: fwd ? 260 : 210,
          freqEnd: 125,
          gain: 0.42,
        });
        break;
      }

      // Cinema Video Screening Room: projector relay switch + brief lamp settle
      case 'projector-open':
        this.bodyTone(ctx, voiceBus, { duration: 0.036, freq: 230 * pitchVar, freqEnd: 95, gain: 0.65 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.018, freq: 1450, q: 2.6, gain: 0.55 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.024, duration: 0.095, freq: 520, freqEnd: 340, q: 1.4, gain: 0.16, attack: 0.02 });
        break;

      case 'projector-close':
        this.bodyTone(ctx, voiceBus, { duration: 0.032, freq: 195 * pitchVar, freqEnd: 88, gain: 0.55 });
        this.noiseBurst(ctx, voiceBus, { duration: 0.016, freq: 980, q: 2.2, gain: 0.42 });
        break;

      // Navigation menu mechanical drawer latch
      case 'menu-open':
        this.noiseBurst(ctx, voiceBus, { duration: 0.016, freq: 1750 * pitchVar, q: 2.8, gain: 0.48 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.012, duration: 0.06, freq: 620, freqEnd: 940, q: 1.5, gain: 0.16, attack: 0.015 });
        break;

      case 'menu-close':
        this.noiseBurst(ctx, voiceBus, { duration: 0.05, freq: 820, freqEnd: 460, q: 1.6, gain: 0.16, attack: 0.01 });
        this.noiseBurst(ctx, voiceBus, { delay: 0.03, duration: 0.016, freq: 1220 * pitchVar, q: 2.6, gain: 0.45 });
        break;

      // Tactile micro-switch click (category filter pills, radio speed/skip buttons)
      case 'switch-filter':
        this.noiseBurst(ctx, voiceBus, { duration: 0.012, freq: 2700 * pitchVar, q: 3.4, gain: 0.58, attack: 0.001 });
        this.bodyTone(ctx, voiceBus, { duration: 0.018, freq: 540 * pitchVar, freqEnd: 260, gain: 0.32 });
        break;

      // Brushed-metal toggle switch (Ambient soundscape on/off)
      case 'toggle-on':
        this.noiseBurst(ctx, voiceBus, { duration: 0.014, freq: 2350 * pitchVar, q: 3.2, gain: 0.52 });
        this.bodyTone(ctx, voiceBus, { duration: 0.025, freq: 440, freqEnd: 620, type: 'sine', gain: 0.24 });
        break;

      case 'toggle-off':
        this.noiseBurst(ctx, voiceBus, { duration: 0.015, freq: 1450 * pitchVar, q: 2.8, gain: 0.48 });
        this.bodyTone(ctx, voiceBus, { duration: 0.025, freq: 380, freqEnd: 220, type: 'sine', gain: 0.24 });
        break;

      // Retro broadcast deck / monitor subtle electronic feedback
      case 'retro-copy':
        this.noiseBurst(ctx, voiceBus, { duration: 0.011, freq: 2400, q: 3.2, gain: 0.4 });
        this.bodyTone(ctx, voiceBus, { delay: 0.01, duration: 0.048, freq: 880, type: 'sine', gain: 0.22 });
        this.bodyTone(ctx, voiceBus, { delay: 0.048, duration: 0.068, freq: 1174.66, type: 'sine', gain: 0.2 });
        break;

      case 'retro-send':
      case 'retro-success':
        this.noiseBurst(ctx, voiceBus, { duration: 0.014, freq: 1950, q: 2.8, gain: 0.46 });
        this.bodyTone(ctx, voiceBus, { delay: 0.015, duration: 0.065, freq: 587.33, type: 'sine', gain: 0.24 });
        this.bodyTone(ctx, voiceBus, { delay: 0.072, duration: 0.11, freq: 880, type: 'sine', gain: 0.22 });
        break;

      case 'retro-error':
        this.bodyTone(ctx, voiceBus, { duration: 0.055, freq: 195, freqEnd: 155, type: 'triangle', gain: 0.42 });
        this.bodyTone(ctx, voiceBus, { delay: 0.072, duration: 0.075, freq: 155, freqEnd: 120, type: 'triangle', gain: 0.38 });
        break;
    }

    return () => {
      try {
        const now = ctx.currentTime;
        voiceBus.gain.cancelScheduledValues(now);
        voiceBus.gain.setValueAtTime(voiceBus.gain.value, now);
        voiceBus.gain.linearRampToValueAtTime(0.0001, now + 0.02);
      } catch {}
    };
  }

  // --------------------------------------------------------------------------
  // Semantic Portfolio Helpers (preserves all existing callers + physical splits)
  // --------------------------------------------------------------------------
  playCdLoad() {
    this.playCue('cd-load');
    this.pulseDrone();
  }

  playCdDock() {
    this.playCue('cd-dock');
  }

  playCdReturn() {
    this.playCue('cd-return');
  }

  playSpineHover(el: Element) {
    if (typeof window === 'undefined' || window.innerWidth < 1024) return;
    if (this.lastHoverTarget?.deref() === el) return;
    this.lastHoverTarget = new WeakRef(el);
    this.playCue('cd-spine-tick');
  }

  clearSpineHover(el?: Element) {
    if (!el || this.lastHoverTarget?.deref() === el) {
      this.lastHoverTarget = null;
    }
  }

  playShelfStep(dir: -1 | 1) {
    this.playCue(dir > 0 ? 'cd-shelf-next' : 'cd-shelf-prev');
  }

  playFilmAdvance(dir: -1 | 1) {
    this.playCue(dir > 0 ? 'film-advance-next' : 'film-advance-prev');
  }

  playShutterOpen() {
    this.playCue('shutter-open');
  }

  playShutterClose() {
    this.playCue('shutter-close');
  }

  playSlideStep(dir: -1 | 1) {
    this.playCue(dir > 0 ? 'slide-next' : 'slide-prev');
  }

  playProjectorOpen() {
    this.playCue('projector-open');
  }

  playProjectorClose() {
    this.playCue('projector-close');
  }

  playMenuOpen() {
    this.playCue('menu-open');
  }

  playMenuClose() {
    this.playCue('menu-close');
  }

  playFilter() {
    this.playCue('switch-filter');
  }

  playOpen() {
    this.playCue('menu-open');
  }

  playClose() {
    this.playCue('menu-close');
  }

  playStep(dir: -1 | 1) {
    this.playCue(dir > 0 ? 'slide-next' : 'slide-prev');
  }

  playCopy() {
    this.playCue('retro-copy');
  }

  playSend() {
    this.playCue('retro-send');
  }

  playSuccess() {
    this.playCue('retro-success');
  }

  playError() {
    this.playCue('retro-error');
  }

  // --------------------------------------------------------------------------
  // Quiet Darkroom Tape Air & Sparse Lo-Fi Felt-Piano Atmosphere
  // Zero continuous droning synth hum. Combines whisper-quiet warm vinyl/room
  // air with sparse, gentle felt-piano chords decaying into warm tape echo.
  // Automatically ducks when switching tabs OR playing an in-site video/radio.
  // --------------------------------------------------------------------------
  private readonly AMBIENT_GAIN = 0.065;
  private readonly CHORD_PROGRESSION: number[][] = [
    [261.63, 329.63, 392.0, 493.88],  // Cmaj7
    [220.0,  261.63, 329.63, 392.0],  // Am7
    [174.61, 220.0,  261.63, 329.63], // Fmaj7
    [196.0,  246.94, 293.66, 392.0],  // G6
  ];
  private chordStep = 0;

  isDroneActive() {
    return this.droneActive;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.droneActive);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit() {
    this.listeners.forEach((fn) => fn(this.droneActive));
  }

  private isDucked() {
    return this.tabDucking || this.videoDucking;
  }

  private syncDuckGain(fadeOutSec = 0.65, fadeInSec = 1.4) {
    if (!this.droneActive || !this.ctx || !this.droneMaster) return;
    const now = this.ctx.currentTime;
    const gain = this.droneMaster.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(Math.max(0.0001, gain.value), now);
    if (this.isDucked()) {
      gain.linearRampToValueAtTime(0.0001, now + fadeOutSec);
    } else {
      this.ctx.resume().catch(() => {});
      gain.linearRampToValueAtTime(this.AMBIENT_GAIN, now + fadeInSec);
    }
  }

  setVideoDucking(duck: boolean) {
    if (this.videoDucking === duck) return;
    this.videoDucking = duck;
    this.syncDuckGain(0.45, 1.3);
  }

  private bindVisibility() {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      this.tabDucking = document.hidden;
      this.syncDuckGain(0.75, 1.5);
    });
  }

  private playFeltNote(freq: number, delaySec: number, level: number) {
    if (!this.ctx || !this.chimeInput) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + delaySec;

    // Soft felt-hammer piano voicing: pure sine fundamental + very faint muted 2nd harmonic
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const overtone = ctx.createGain();
    const env = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, t0);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2, t0);
    overtone.gain.value = 0.045;

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(level, t0 + 0.08);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + 4.8);

    osc1.connect(env);
    osc2.connect(overtone);
    overtone.connect(env);
    env.connect(this.chimeInput);

    osc1.start(t0);
    osc2.start(t0);
    osc1.stop(t0 + 5.0);
    osc2.stop(t0 + 5.0);
  }

  private triggerAmbientChord() {
    if (!this.droneActive || this.isDucked() || !this.ctx || !this.chimeInput) return;
    const chord = this.CHORD_PROGRESSION[this.chordStep % this.CHORD_PROGRESSION.length];
    this.chordStep = (this.chordStep + 1) % this.CHORD_PROGRESSION.length;

    // Gentle arpeggiated felt-piano roll (notes enter ~110ms apart, lots of quiet space after)
    chord.forEach((freq, i) => {
      const jitter = Math.random() * 0.03;
      this.playFeltNote(freq, i * 0.115 + jitter, 0.22 - i * 0.025);
    });
  }

  private scheduleChime() {
    if (this.chimeTimer) clearTimeout(this.chimeTimer);
    if (!this.droneActive) return;
    const delayMs = 6400 + Math.random() * 2200;
    this.chimeTimer = setTimeout(() => {
      if (!this.droneActive) return;
      this.triggerAmbientChord();
      this.scheduleChime();
    }, delayMs);
  }

  private buildDroneGraph(ctx: AudioContext) {
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.connect(ctx.destination);

    // 1. Ultra-quiet cozy vinyl/film room air bed (with rare, subtle analog dust crackles)
    const bedLen = ctx.sampleRate * 6;
    const bedBuf = ctx.createBuffer(1, bedLen, ctx.sampleRate);
    const data = bedBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bedLen; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.028 * white) / 1.028;
      // Sparse soft vinyl dust micro-pops (~2-3 per second, ultra-low amplitude)
      const pop = Math.random() < 0.00007 ? (Math.random() * 2 - 1) * 0.35 : 0;
      data[i] = last * 0.85 + pop;
    }
    const bedSrc = ctx.createBufferSource();
    bedSrc.buffer = bedBuf;
    bedSrc.loop = true;

    const bedFilter = ctx.createBiquadFilter();
    bedFilter.type = 'bandpass';
    bedFilter.frequency.value = 1150;
    bedFilter.Q.value = 0.55;

    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.18;

    bedSrc.connect(bedFilter);
    bedFilter.connect(bedGain);
    bedGain.connect(master);
    bedSrc.start();

    // 2. Warm felt-piano + soft lo-fi tape-delay bus
    const chimeIn = ctx.createGain();
    chimeIn.gain.value = 1.0;

    const chimeTone = ctx.createBiquadFilter();
    chimeTone.type = 'lowpass';
    chimeTone.frequency.value = 1100;
    chimeTone.Q.value = 0.5;

    const delay = ctx.createDelay(1.2);
    delay.delayTime.value = 0.54;

    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = 0.38;

    const delayDamp = ctx.createBiquadFilter();
    delayDamp.type = 'lowpass';
    delayDamp.frequency.value = 820;

    chimeIn.connect(chimeTone);
    chimeTone.connect(master);
    chimeTone.connect(delay);
    delay.connect(delayDamp);
    delayDamp.connect(master);
    delayDamp.connect(delayFeedback);
    delayFeedback.connect(delay);

    this.droneMaster = master;
    this.droneFilter = chimeTone;
    this.chimeInput = chimeIn;
  }

  async startDrone() {
    if (typeof window === 'undefined' || this.droneActive) return;
    this.bindVisibility();

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.droneMaster) {
      this.buildDroneGraph(ctx);
    }

    this.droneActive = true;
    this.tabDucking = document.hidden;

    const now = ctx.currentTime;
    const gain = this.droneMaster!.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(Math.max(0.0001, gain.value), now);
    if (!this.isDucked()) {
      gain.exponentialRampToValueAtTime(this.AMBIENT_GAIN, now + 1.4);
    }

    this.playCue('toggle-on');
    setTimeout(() => this.triggerAmbientChord(), 380);
    this.scheduleChime();
    this.emit();
  }

  stopDrone() {
    if (!this.droneActive || !this.ctx || !this.droneMaster) return;
    this.droneActive = false;
    if (this.chimeTimer) {
      clearTimeout(this.chimeTimer);
      this.chimeTimer = null;
    }

    const now = this.ctx.currentTime;
    const gain = this.droneMaster.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(Math.max(0.0001, gain.value), now);
    gain.exponentialRampToValueAtTime(0.0001, now + 0.8);

    this.playCue('toggle-off');
    this.emit();
  }

  async toggleDrone() {
    if (this.droneActive) {
      this.stopDrone();
    } else {
      await this.startDrone();
    }
  }

  pulseDrone() {
    if (!this.droneActive || !this.ctx || !this.droneFilter || this.isDucked()) return;
    const now = this.ctx.currentTime;
    const f = this.droneFilter.frequency;
    f.cancelScheduledValues(now);
    f.setValueAtTime(Math.max(900, f.value), now);
    f.linearRampToValueAtTime(1550, now + 0.35);
    f.exponentialRampToValueAtTime(1100, now + 1.8);
  }
}

declare global {
  interface Window {
    __SITE_SOUND__?: SiteSoundEngine;
  }
}

export function getSound(): SiteSoundEngine {
  if (typeof window !== 'undefined') {
    if (!window.__SITE_SOUND__) {
      window.__SITE_SOUND__ = new SiteSoundEngine();
    }
    return window.__SITE_SOUND__;
  }
  return new SiteSoundEngine();
}
