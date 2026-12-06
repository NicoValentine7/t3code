import { cleanJapaneseSpeech } from "./japaneseSpeechCleanup";
import { repairJapaneseProsody } from "./prosodyCleanup";

const SAMPLE_RATE = 16_000;
// The desktop speech bridge accepts at most five minutes of mono PCM.
const MAX_DURATION_MS = 295_000;

export interface ZenSpeechRecording {
  finish(): Promise<string>;
  cancel(): void;
}

type RecordingResult = { blob: Blob } | { error: Error };

async function decodeMonoSpeech(blob: Blob): Promise<Float32Array> {
  const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
  let mono = audio;
  if (audio.numberOfChannels > 1) {
    const downmix = new OfflineAudioContext(1, audio.length, SAMPLE_RATE);
    const source = downmix.createBufferSource();
    source.buffer = audio;
    source.connect(downmix.destination);
    source.start();
    mono = await downmix.startRendering();
  }
  return mono.getChannelData(0);
}

export async function startZenSpeech(): Promise<ZenSpeechRecording> {
  const desktop = window.desktopBridge;
  const speech = desktop?.appleSpeech;
  if (!speech || desktop.getClientPlatform() !== "darwin" || !navigator.mediaDevices) {
    throw new Error("この環境ではT3の音声入力を利用できません。");
  }
  const stream = await navigator.mediaDevices
    .getUserMedia({ audio: { channelCount: 1 }, video: false })
    .catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        throw new Error("T3にマイクの使用を許可してください。");
      }
      throw new Error("マイクを使えませんでした。接続を確認してください。");
    });
  const tracks = stream.getTracks();
  const releaseMicrophone = () => tracks.forEach((track) => track.stop());
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream);
  } catch {
    releaseMicrophone();
    throw new Error("録音を開始できませんでした。");
  }

  const chunks: Blob[] = [];
  const recording = Promise.withResolvers<RecordingResult>();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let finished: Promise<string> | undefined;
  const abortError = () => new DOMException("録音を取り消しました。", "AbortError");
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const abort = (error: Error) => {
    clearTimeout(deadline);
    recording.resolve({ error });
    chunks.length = 0;
    stop();
    releaseMicrophone();
  };

  recorder.addEventListener("dataavailable", ({ data }) => {
    if (data.size > 0) chunks.push(data);
  });
  recorder.addEventListener("error", () => abort(new Error("録音中に問題が発生しました。")));
  recorder.addEventListener("stop", () => {
    clearTimeout(deadline);
    releaseMicrophone();
    recording.resolve({ blob: new Blob(chunks, { type: recorder.mimeType }) });
    chunks.length = 0;
  });
  for (const track of tracks) {
    track.addEventListener("ended", () => abort(new Error("録音中にマイクの接続が切れました。")), {
      once: true,
    });
  }
  try {
    recorder.start();
  } catch {
    releaseMicrophone();
    throw new Error("録音を開始できませんでした。");
  }
  deadline = setTimeout(
    () => abort(new Error("録音は5分までです。内容を分けて話してください。")),
    MAX_DURATION_MS,
  );

  const locale = "ja-JP";
  const prepared = speech.prepare(locale).catch(() => null);

  const finish = async (): Promise<string> => {
    stop();
    const result = await recording.promise;
    if (cancelled) throw abortError();
    if ("error" in result) throw result.error;
    if (result.blob.size === 0) return "";
    const preparation = await prepared;
    if (cancelled) throw abortError();
    if (!preparation?.ok) {
      throw new Error("日本語の文字起こしを準備できませんでした。");
    }
    const pcm = await decodeMonoSpeech(result.blob).catch(() => {
      throw new Error("録音した音声を読み取れませんでした。");
    });
    if (cancelled) throw abortError();
    const transcript = await speech
      .transcribe({
        locale: preparation.value,
        pcm: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      })
      .catch(() => null);
    if (cancelled) throw abortError();
    if (!transcript?.ok) throw new Error("文字起こしができませんでした。");
    return cleanJapaneseSpeech(
      repairJapaneseProsody(transcript.value, transcript.timings ?? [], pcm).trim(),
    );
  };

  return {
    finish: () => (finished ??= finish()),
    cancel: () => {
      cancelled = true;
      abort(abortError());
    },
  };
}
