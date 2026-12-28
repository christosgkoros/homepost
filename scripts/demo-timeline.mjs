// Pure timing helpers for scripts/demo-record.mjs. The demo is rendered one frame at a time, so
// every bit of motion (typing, scrolling, the tap indicator) is a list of per-frame values made
// here from frame counts and a fixed seed: the same code always gives the same video.

export const FPS = 30;

/** Whole frames for a number of seconds at FPS */
export const seconds = (s) => Math.round(s * FPS);

/**
 * A small seeded random number generator (mulberry32), so "random" variations repeat exactly.
 * @param {number} seed
 * @returns {() => number} values in [0, 1)
 */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Splits text into what is typed on each frame: one to three characters a frame, varied by a
 * seeded generator, with a one-frame beat after a word and a longer one after a sentence. A
 * pause frame is an empty string.
 * @param {string} text
 * @param {{ seed?: number, min?: number, max?: number }} [options]
 * @returns {string[]}
 */
export function typingFrames(text, { seed = 1, min = 1, max = 3 } = {}) {
  const random = seededRandom(seed);
  const chars = Array.from(text);
  const frames = [];
  let i = 0;
  while (i < chars.length) {
    const size = min + Math.floor(random() * (max - min + 1));
    let chunk = "";
    // A chunk ends at a space or punctuation mark, so the beat after it falls in the right place
    while (chunk.length < size && i < chars.length) {
      const char = chars[i++];
      chunk += char;
      if (/[\s.,!?]/.test(char)) break;
    }
    frames.push(chunk);
    const last = chunk.at(-1);
    if (i < chars.length && /[.!?]/.test(last)) frames.push("", "", "", "");
    else if (i < chars.length && last === " " && random() < 0.35) frames.push("");
  }
  return frames;
}

/** Slow start, slow end: t from 0 to 1 */
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Scroll positions, one a frame, easing from one to the other; the last is exactly `to`.
 * @param {number} from
 * @param {number} to
 * @param {number} frames
 * @returns {number[]} whole pixels
 */
export function scrollFrames(from, to, frames) {
  if (frames < 1) return [];
  return Array.from({ length: frames }, (_, i) =>
    Math.round(from + (to - from) * easeInOutCubic((i + 1) / frames)),
  );
}

/**
 * The soft tap indicator, one value a frame: a circle that appears, grows a little and fades.
 * `tapFrame` is the index of the frame the control is actually tapped on: when the circle is
 * fully shown, so the press lines up with what the viewer sees.
 * @param {number} [frames]
 * @returns {{ frames: { opacity: number, scale: number }[], tapFrame: number }}
 */
export function tapIndicator(frames = seconds(0.6)) {
  const grow = Math.max(1, Math.round(frames / 3));
  const values = Array.from({ length: frames }, (_, i) => {
    if (i < grow) {
      const t = easeInOutCubic((i + 1) / grow);
      return { opacity: round(PEAK * t), scale: round(0.6 + 0.4 * t) };
    }
    const t = easeInOutCubic((i - grow + 1) / (frames - grow));
    return { opacity: round(PEAK * (1 - t)), scale: round(1 + 0.25 * t) };
  });
  return { frames: values, tapFrame: grow - 1 };
}

// Soft: never more than this opaque
const PEAK = 0.55;
const round = (n) => Math.round(n * 1000) / 1000;

/**
 * The composed story, one state a frame: which stage layer and which caption show, and how much.
 * Each scene names its layer (scenes can share one) and lasts `frames`. Over its first `fade`
 * frames the scene before fades out, then this one fades in, so two texts never show on top of
 * each other; the last scene fades back into the first over its own last `fade` frames, so the
 * video loops without a jump. Captions are keyed by scene.
 * @param {{ layer: string, frames: number }[]} scenes
 * @param {number} fade
 * @returns {{ scene: number, layers: Record<string, number>, captions: Record<number, number> }[]}
 */
export function storyFrames(scenes, fade) {
  const mix = (from, to, t) =>
    from === undefined || from === to
      ? { [to]: 1 }
      : {
          [from]: round(1 - easeInOutCubic(Math.min(1, 2 * t))),
          [to]: round(easeInOutCubic(Math.max(0, 2 * t - 1))),
        };
  const frames = [];
  for (const [s, scene] of scenes.entries()) {
    if (scene.frames < 2 * fade) throw new Error(`Scene ${s} is shorter than two fades`);
    for (let k = 0; k < scene.frames; k++) {
      let from = s > 0 && k < fade ? s - 1 : undefined;
      let to = s;
      let t = (k + 1) / fade;
      const left = scene.frames - k;
      if (s === scenes.length - 1 && left <= fade) {
        from = s;
        to = 0;
        t = (fade - left + 1) / fade;
      }
      const layer = (i) => (i === undefined ? undefined : scenes[i].layer);
      frames.push({
        scene: s,
        layers: mix(layer(from), layer(to), t),
        captions: mix(from, to, t),
      });
    }
  }
  return frames;
}
