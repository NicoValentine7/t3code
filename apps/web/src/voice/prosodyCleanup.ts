import type { DesktopAppleSpeechTiming } from "@t3tools/contracts";

const sampleRate = 16_000;
const analysisRate = 4_000;
const periodMin = Math.floor(analysisRate / 450);
const periodMax = Math.ceil(analysisRate / 80);
const windowSize = 108;
const frameSize = windowSize + periodMax + 1;
const hop = 40;

export function pitchTrack(pcm: Float32Array, start: number, end: number, threshold: number) {
  const first = Math.max(0, Math.round(start * sampleRate));
  const last = Math.min(pcm.length, Math.round(end * sampleRate));
  const samples = new Float32Array(Math.max(0, Math.floor((last - first) / 4)));
  for (let i = 0; i < samples.length; i++) {
    const index = first + i * 4;
    samples[i] = (pcm[index]! + pcm[index + 1]! + pcm[index + 2]! + pcm[index + 3]!) / 4;
  }
  const frames: { time: number; hz: number; rms: number }[] = [];
  const difference = new Float64Array(periodMax + 2);
  difference[0] = 1;
  for (let offset = 0; offset + frameSize <= samples.length; offset += hop) {
    let energy = 0;
    let mean = 0;
    for (let i = offset; i < offset + frameSize; i++) {
      const sample = samples[i]!;
      energy += sample * sample;
      mean += sample;
    }
    const rms = Math.sqrt(energy / frameSize - (mean / frameSize) ** 2);
    if (!(rms > 0.001)) continue;

    // YIN cumulative mean normalized difference and first credible local minimum.
    let sum = 0;
    for (let lag = 1; lag <= periodMax + 1; lag++) {
      let squared = 0;
      for (let i = offset; i < offset + windowSize; i++) {
        const delta = samples[i]! - samples[i + lag]!;
        squared += delta * delta;
      }
      sum += squared;
      difference[lag] = sum > 0 ? (squared * lag) / sum : 1;
    }
    for (let lag = periodMin; lag <= periodMax; lag++) {
      const left = difference[lag - 1]!;
      const center = difference[lag]!;
      const right = difference[lag + 1]!;
      if (center >= threshold || center > left || center >= right) continue;
      const period = lag + (left - right) / (2 * (left + right - 2 * center));
      const hz = analysisRate / period;
      if (hz >= 80 && hz <= 450) {
        frames.push({
          time: first / sampleRate + (offset + (windowSize + period) / 2) / analysisRate,
          hz,
          rms,
        });
      }
      break;
    }
  }
  return frames;
}

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;
const semitones = (from: number, to: number) => 12 * Math.log2(to / from);

function hasContinuation(pcm: Float32Array, left: number, right: number) {
  const gap = right - left;
  if (gap < 0.149 || gap > 0.901) return false;
  const frames = pitchTrack(pcm, left - 0.45, left + 0.01, 0.35);
  const last = frames.at(-1);
  if (!last || left - last.time > 0.25) return false;
  const early = frames.filter(
    (frame) => frame.time >= last.time - 0.23 && frame.time < last.time - 0.1,
  );
  const late = frames.filter((frame) => frame.time >= last.time - 0.08);
  if (early.length < 6 || late.length < 2) return false;
  const change = semitones(
    median(early.map((frame) => frame.hz)),
    median(late.map((frame) => frame.hz)),
  );
  if (change < -2 || change > 4) return false;

  const quietRms = median(late.map((frame) => frame.rms)) * 0.45;
  let quiet = 0;
  for (let i = Math.round(left * sampleRate); i + 160 <= Math.round(right * sampleRate); i += 160) {
    let energy = 0;
    for (let j = i; j < i + 160; j++) energy += pcm[j]! ** 2;
    quiet = energy < quietRms ** 2 * 160 ? quiet + 1 : 0;
    if (quiet >= 10) return true;
  }
  return false;
}

function hasQuestionRise(pcm: Float32Array, end: number, wordEnd: number, phrase: string) {
  if (/[よわね]$/u.test(phrase)) return false;
  const questionEnding = /(?:か|かな|の|は|って)$/u.test(phrase);
  const frames = pitchTrack(pcm, end - 0.34, end, questionEnding ? 0.28 : 0.2);
  if (rises(frames, end, questionEnding ? 2.7 : 4, questionEnding ? 3 : 4)) return true;
  if (!/(?:か|かな)$/u.test(phrase)) return false;

  // A fading or creaky tail can follow the voiced rise in an explicit question.
  const voiced = pitchTrack(pcm, wordEnd - 0.5, wordEnd, 0.35);
  const tail = voiced.filter((frame) => frame.time >= wordEnd - 0.25);
  const peak = Math.max(...tail.map((frame) => frame.rms));
  const strong = voiced.filter((frame) => frame.time < wordEnd - 0.25 || frame.rms >= peak * 0.55);
  return rises(strong, wordEnd, 4, 4, 0.22, 0.37);
}

function rises(
  frames: ReturnType<typeof pitchTrack>,
  end: number,
  minimumRise: number,
  minimumTail: number,
  recency = 0.13,
  baselineWindow = 0.24,
) {
  const last = frames.at(-1);
  if (!last || end - last.time > recency) return false;
  const early = frames.filter(
    (frame) => frame.time >= last.time - baselineWindow && frame.time < last.time - 0.085,
  );
  const late = frames.filter((frame) => frame.time >= last.time - 0.049);
  if (early.length < 5 || late.length < minimumTail) return false;
  const baseline = median(early.map((frame) => frame.hz));
  const change = semitones(baseline, median(late.map((frame) => frame.hz)));
  const spread = semitones(
    Math.min(...late.map((frame) => frame.hz)),
    Math.max(...late.map((frame) => frame.hz)),
  );
  return spread < 5 && change >= minimumRise && change < 10;
}

export const protectedSpeechSpans =
  /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|\x60[^\x60\n]*(?:\x60|(?=\n|$))|「[^」]*(?:」|$)|『[^』]*(?:』|$)|“[^”]*(?:”|$)|"[^"\n]*(?:"|(?=\n|$))/gu;

export function repairJapaneseProsody(
  text: string,
  timings: readonly DesktopAppleSpeechTiming[],
  pcm: Float32Array,
): string {
  if (timings.length === 0 || text.length > 16_384) return text;
  const duration = pcm.length / sampleRate;
  const timedCharacters = new Map<number, DesktopAppleSpeechTiming>();
  for (const timing of timings) {
    if (
      timing.start < 0 ||
      timing.end <= timing.start ||
      timing.end > duration + 0.01 ||
      timing.to > text.length
    )
      continue;
    for (let i = timing.from; i < timing.to; i++) timedCharacters.set(i, timing);
  }
  const protectedRanges = Array.from(text.matchAll(protectedSpeechSpans), (span) => ({
    from: span.index,
    to: span.index + span[0].length,
  }));
  const protectedAt = (from: number, to: number) =>
    protectedRanges.some((span) => from < span.to && to > span.from);

  const edits: { from: number; to: number; value: string }[] = [];
  const mergedBoundaries = new Set<number>();
  for (const match of text.matchAll(
    /(?:とか|で)。(?:[\p{Zs}\t])*(もう|も|は|が|で|と|を|に)(?=[。、，]|\s*$)/gu,
  )) {
    const from = match.index + match[0].indexOf("。");
    const end = match.index + match[0].length;
    const left = timedCharacters.get(from - 1);
    const right = timedCharacters.get(end - match[1]!.length);
    if (
      !left ||
      !right ||
      left.to > from + 1 ||
      right.from <= from ||
      protectedAt(match.index, end)
    )
      continue;
    if (!hasContinuation(pcm, left.end, right.start)) continue;
    const terminal = /^。?\s*$/u.test(text.slice(end));
    edits.push({
      from,
      to: terminal && text[end] === "。" ? end + 1 : end,
      value: match[1] === "もう" ? "も" : match[1]!,
    });
    mergedBoundaries.add(from);
    mergedBoundaries.add(end);
  }

  for (const match of text.matchAll(/([^。！？!?\n]+)([。！？!?\n]|$)/gu)) {
    if (match[2] !== "。" && match[2] !== "") continue;
    const phrase = match[1]!.trimEnd();
    if (!/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]$/u.test(phrase)) continue;
    const end = match.index + phrase.length;
    const boundary = match[2] === "。" ? match.index + match[1]!.length : end;
    const terminalPeriod = match[2] === "。";
    if (mergedBoundaries.has(boundary) || protectedAt(end - 1, boundary + Number(terminalPeriod)))
      continue;
    const word = timedCharacters.get(end - 1);
    if (!word || word.to > boundary + Number(terminalPeriod)) continue;
    const punctuation = terminalPeriod ? timedCharacters.get(boundary) : undefined;
    const acousticEnd = Math.min(
      duration,
      word.end + 0.18,
      punctuation?.end ?? (terminalPeriod ? word.end : duration),
    );
    if (hasQuestionRise(pcm, acousticEnd, word.end, phrase)) {
      edits.push({ from: boundary, to: boundary + Number(terminalPeriod), value: "？" });
    }
  }

  let result = text;
  for (const edit of edits.toSorted((a, b) => b.from - a.from)) {
    result = result.slice(0, edit.from) + edit.value + result.slice(edit.to);
  }
  return result;
}
