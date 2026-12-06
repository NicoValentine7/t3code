import { describe, expect, it } from "vite-plus/test";

import { cleanJapaneseSpeech } from "./japaneseSpeechCleanup";
import { pitchTrack, repairJapaneseProsody } from "./prosodyCleanup";

describe("Japanese speech cleanup", () => {
  it.each([
    ["えーと、文字として文字というか文章として整理した形で", "文章として整理した形で"],
    ["一番モデルがたあ推論が高いやつ", "一番推論が高いやつ"],
    ["評価とかさ。あ、もし公式ドキュメントがあったら", "評価とか、もし公式ドキュメントがあったら"],
    ["アーキテクチャー。がまず必要", "アーキテクチャーがまず必要"],
    ["まず確認。火曜日にしよう、いや待って水曜日で。", "まず確認。水曜日で。"],
    ["仕様について、仕様について確認して", "仕様について確認して"],
    ["えーと、一つ目は原因。２つ目は影響。", "1. 原因\n2. 影響"],
    ["一つ目は原因。三つ目は影響。", "一つ目は原因。三つ目は影響。"],
    ["えーと、", "えーと、"],
    [
      "「えーと、モデルがたあ推論が」と `えっと、` を引用。あ、もし必要なら",
      "「えーと、モデルがたあ推論が」と `えっと、` を引用。もし必要なら",
    ],
    [
      "彼は火曜日にしよう、いや待って水曜日でと言った。",
      "彼は火曜日にしよう、いや待って水曜日でと言った。",
    ],
  ])("cleans %s without discarding intentional speech", (speech, expected) => {
    expect(cleanJapaneseSpeech(speech)).toBe(expected);
  });
});

describe("Japanese speech prosody", () => {
  const sampleRate = 16_000;
  function signal(duration: number, frequency: (seconds: number) => number): Float32Array {
    let phase = 0;
    return Float32Array.from({ length: duration * sampleRate }, (_, index) => {
      const hz = frequency(index / sampleRate);
      phase += (2 * Math.PI * hz) / sampleRate;
      return hz === 0 ? 0 : Math.sin(phase) * 0.2;
    });
  }

  it.each([
    [130, 205, "どう思うの。", "どう思うの？"],
    [205, 130, "どう思うの。", "どう思うの。"],
    [130, 205, "そうですよ。", "そうですよ。"],
    [130, 205, "これは", "これは？"],
  ])("uses terminal F0 with %i to %i Hz for %s", (from, to, text, expected) => {
    const pcm = signal(0.42, (time) => from + ((to - from) * Math.max(0, time - 0.16)) / 0.26);
    const toOffset = text.endsWith("。") ? text.length - 1 : text.length;
    expect(repairJapaneseProsody(text, [{ from: 0, to: toOffset, start: 0, end: 0.42 }], pcm)).toBe(
      expected,
    );
  });

  it.each([
    [0.32, 0, "話とかも", "話とか。もう。"],
    [0.32, -65, "話とか。もう。", "話とか。もう。"],
    [1.05, 0, "話とか。もう。", "話とか。もう。"],
    [0.32, 0, "「話とか。もう。」", "「話とか。もう。」"],
  ])("checks the aligned pause (%f s) and lowering (%i Hz)", (gap, delta, expected, base) => {
    const start = 0.42 + gap;
    const pcm = signal(start + 0.18, (time) =>
      time < 0.42 ? 155 + (delta * Math.max(0, time - 0.17)) / 0.25 : time < start ? 0 : 145,
    );
    const offset = base.startsWith("「") ? 1 : 0;
    expect(
      repairJapaneseProsody(
        base,
        [
          { from: offset, to: 3 + offset, start: 0, end: 0.42 },
          { from: 4 + offset, to: 6 + offset, start, end: start + 0.18 },
        ],
        pcm,
      ),
    ).toBe(expected);
    expect(repairJapaneseProsody(base, [], pcm)).toBe(base);
  });

  it("keeps an audible rise ahead of a weak terminal tail in an explicit question", () => {
    const pcm = signal(0.5, (time) => {
      if (time < 0.16) return 90;
      if (time < 0.21 || time > 0.42) return 0;
      return time < 0.34 ? 146 : 108;
    });
    for (let i = 0.34 * sampleRate; i < pcm.length; i++) pcm[i] = pcm[i]! * 0.24;
    const phrase = "どうかな。";
    expect(repairJapaneseProsody(phrase, [{ from: 0, to: 4, start: 0, end: 0.5 }], pcm)).toBe(
      "どうかな？",
    );
  });

  it("tracks a known fundamental across the pitch band", () => {
    for (const hz of [82, 160, 280, 435]) {
      const track = pitchTrack(
        signal(0.25, () => hz),
        0,
        0.25,
        0.18,
      );
      expect(track.length).toBeGreaterThan(15);
      expect(Math.max(...track.map((frame) => Math.abs(frame.hz - hz)))).toBeLessThan(3);
    }
  });
});
