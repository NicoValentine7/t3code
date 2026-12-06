import { describe, expect, it } from "vite-plus/test";

import { cleanJapaneseSpeech } from "./japaneseSpeechCleanup";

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
