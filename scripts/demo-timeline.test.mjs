import { describe, expect, it } from "vitest";
import {
  FPS,
  easeInOutCubic,
  scrollFrames,
  seconds,
  seededRandom,
  storyFrames,
  tapIndicator,
  typingFrames,
} from "./demo-timeline.mjs";

const NOTE = "Finally fixed the squeaky gate. Two screws and a bit of oil.";

describe("seconds", () => {
  it("counts whole frames at 30 fps", () => {
    expect(FPS).toBe(30);
    expect(seconds(1)).toBe(30);
    expect(seconds(0.5)).toBe(15);
    expect(seconds(0.61)).toBe(18);
  });
});

describe("seededRandom", () => {
  it("repeats for a seed and differs between seeds", () => {
    const take = (seed) => Array.from({ length: 5 }, seededRandom(seed));
    expect(take(7)).toEqual(take(7));
    expect(take(7)).not.toEqual(take(8));
    for (const n of take(7)) {
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });
});

describe("typingFrames", () => {
  const frames = typingFrames(NOTE);

  it("types the whole text, in order", () => {
    expect(frames.join("")).toBe(NOTE);
  });

  it("is the same every time", () => {
    expect(typingFrames(NOTE)).toEqual(frames);
    expect(typingFrames(NOTE, { seed: 2 })).not.toEqual(frames);
  });

  it("types one to three characters a frame, with some variation", () => {
    const typed = frames.filter(Boolean);
    for (const chunk of typed) expect(chunk.length).toBeLessThanOrEqual(3);
    expect(new Set(typed.map((chunk) => chunk.length)).size).toBeGreaterThan(1);
    // Mostly typing: no run of more than four still frames, so it never looks stuck
    expect(frames.join("|")).not.toMatch(/\|{6}/);
  });

  it("pauses after a sentence, not at the end", () => {
    const stop = frames.findIndex((chunk) => chunk.endsWith("."));
    expect(frames.slice(stop + 1, stop + 5)).toEqual(["", "", "", ""]);
    expect(frames.at(-1)).not.toBe("");
  });

  it("handles short and empty text", () => {
    expect(typingFrames("")).toEqual([]);
    expect(typingFrames("home diy").join("")).toBe("home diy");
  });
});

describe("easeInOutCubic", () => {
  it("starts at 0, ends at 1, is halfway at the middle and slow at both ends", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(0.1)).toBeLessThan(0.1);
    expect(easeInOutCubic(0.9)).toBeGreaterThan(0.9);
  });
});

describe("scrollFrames", () => {
  it("eases from one position to the other and ends exactly there", () => {
    const ys = scrollFrames(0, 300, 20);
    expect(ys).toHaveLength(20);
    expect(ys.at(-1)).toBe(300);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1]);
    // Small steps at the ends, bigger in the middle
    expect(ys[1] - ys[0]).toBeLessThan(ys[10] - ys[9]);
    expect(ys[19] - ys[18]).toBeLessThan(ys[10] - ys[9]);
  });

  it("scrolls up as well, in whole pixels, and gives nothing for no frames", () => {
    const ys = scrollFrames(200, 50, 7);
    expect(ys.at(-1)).toBe(50);
    expect(ys.every(Number.isInteger)).toBe(true);
    expect(scrollFrames(0, 100, 0)).toEqual([]);
  });
});

describe("tapIndicator", () => {
  it("fades in to a soft circle, taps when it is fully shown, then grows and fades out", () => {
    const { frames, tapFrame } = tapIndicator(18);
    expect(frames).toHaveLength(18);
    const peak = Math.max(...frames.map((f) => f.opacity));
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(0.6);
    expect(frames[tapFrame].opacity).toBe(peak);
    expect(frames[0].opacity).toBeLessThan(peak);
    expect(frames.at(-1).opacity).toBe(0);
    expect(frames.at(-1).scale).toBeGreaterThan(frames[tapFrame].scale);
  });

  it("defaults to about six tenths of a second", () => {
    expect(tapIndicator().frames).toHaveLength(seconds(0.6));
  });
});

describe("storyFrames", () => {
  const scenes = [
    { layer: "phone", frames: 10 },
    { layer: "phone", frames: 10 },
    { layer: "file", frames: 10 },
  ];
  const frames = storyFrames(scenes, 4);

  it("gives one state a frame, starting on the first scene alone", () => {
    expect(frames).toHaveLength(30);
    expect(frames[0]).toEqual({ scene: 0, layers: { phone: 1 }, captions: { 0: 1 } });
    expect(frames[9]).toEqual({ scene: 0, layers: { phone: 1 }, captions: { 0: 1 } });
  });

  it("keeps a layer two scenes share, and crossfades their captions", () => {
    expect(frames.slice(10, 14).map((f) => f.layers)).toEqual(Array(4).fill({ phone: 1 }));
    const captions = frames.slice(10, 14).map((f) => f.captions);
    expect(captions[0][0]).toBeGreaterThan(0);
    expect(captions[1]).toEqual({ 0: 0, 1: 0 });
    expect(captions[3]).toEqual({ 0: 0, 1: 1 });
    expect(frames[14].captions).toEqual({ 1: 1 });
  });

  it("fades one layer out before the next fades in, so they never overlap", () => {
    const layers = frames.slice(20, 24).map((f) => f.layers);
    for (const { phone, file } of layers) expect(Math.min(phone, file)).toBe(0);
    expect(layers[0].phone).toBeGreaterThan(0);
    expect(layers[1]).toEqual({ phone: 0, file: 0 });
    expect(layers[2].file).toBeGreaterThan(0);
    expect(layers[3]).toEqual({ phone: 0, file: 1 });
  });

  it("ends back on the first scene, so it loops without a jump", () => {
    expect(frames[25]).toEqual({ scene: 2, layers: { file: 1 }, captions: { 2: 1 } });
    expect(frames.at(-1)).toEqual({
      scene: 2,
      layers: { file: 0, phone: 1 },
      captions: { 2: 0, 0: 1 },
    });
    expect(frames.at(-2).layers.phone).toBeLessThan(1);
  });

  it("refuses a scene too short for its fades", () => {
    expect(() => storyFrames([{ layer: "phone", frames: 5 }], 4)).toThrow(/shorter/);
  });
});
