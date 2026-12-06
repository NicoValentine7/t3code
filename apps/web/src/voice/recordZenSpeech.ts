import { cleanJapaneseSpeech } from "./japaneseSpeechCleanup";
import pcmRecorder from "./nagiPcmRecorder.js?url&no-inline";
import { repairJapaneseProsody } from "./prosodyCleanup";

const SPEECH_SAMPLE_RATE = 16_000;
const MAX_DURATION_MS = 295_000;
const MAX_PENDING_CHUNKS = 32;

export interface ZenSpeechRecording {
  finish(): Promise<string>;
  cancel(): void;
}

type EndStatus = "finished" | "cancelled" | "interrupted";

async function toSpeechPcm(chunks: Float32Array[], rate: number): Promise<Float32Array> {
  const frames = chunks.reduce((total, chunk) => total + chunk.length, 0);
  if (frames === 0) return new Float32Array();
  const resampler = new OfflineAudioContext(
    1,
    Math.max(1, Math.ceil((frames * SPEECH_SAMPLE_RATE) / rate)),
    SPEECH_SAMPLE_RATE,
  );
  const buffer = resampler.createBuffer(1, frames, rate);
  const mono = buffer.getChannelData(0);
  let offset = 0;
  for (const chunk of chunks) {
    mono.set(chunk, offset);
    offset += chunk.length;
  }
  if (rate === SPEECH_SAMPLE_RATE) return mono;
  const source = resampler.createBufferSource();
  source.buffer = buffer;
  source.connect(resampler.destination);
  source.start();
  return (await resampler.startRendering()).getChannelData(0);
}

export async function startZenSpeech(): Promise<ZenSpeechRecording> {
  const desktop = window.desktopBridge;
  const speech = desktop?.appleSpeech;
  const archive = desktop?.nagiRecording;
  if (!speech || !archive || desktop.getClientPlatform() !== "darwin" || !navigator.mediaDevices) {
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
  const release = () => tracks.forEach((track) => track.stop());
  let context: AudioContext | undefined;
  let stage = "capture";
  try {
    const sampleRate = stream.getAudioTracks()[0]?.getSettings().sampleRate;
    context = sampleRate ? new AudioContext({ sampleRate }) : new AudioContext();
    stage = "worklet";
    await context.audioWorklet.addModule(pcmRecorder);
    await context.resume();
    stage = "archive-start";
    const id = await archive.start(context.sampleRate);
    return capture(context, id);
  } catch (error) {
    console.warn("[nagi-recording] Could not start", {
      stage,
      errorName: error instanceof Error ? error.name : "unknown",
    });
    release();
    void context?.close().catch(() => undefined);
    throw new Error("録音の保存を開始できませんでした。");
  }

  function capture(audio: AudioContext, id: string): ZenSpeechRecording {
    if (!archive || !speech) throw new Error("録音を開始できませんでした。");
    const rate = audio.sampleRate;
    const source = audio.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(audio, "nagi-pcm-recorder", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 1,
    });
    const chunks: Float32Array[] = [];
    const closed = Promise.withResolvers<void>();
    let writing = Promise.resolve();
    let sequence = 0;
    let pending = 0;
    let storageFailed = false;
    let stop: Promise<void> | undefined;
    let finished: Promise<string> | undefined;
    let status: EndStatus = "finished";
    let failure: Error | undefined;
    const saveError = () =>
      new Error("録音の保存が途中で止まりました。保存済みの音声は残っています。");
    const halt = (next: EndStatus, error?: Error): Promise<void> => {
      if (next !== "finished") status = next;
      failure ??= error;
      if (stop) return stop;
      clearTimeout(timeout);
      node.port.postMessage("seal", []);
      const deadline = setTimeout(() => {
        status = "interrupted";
        failure ??= saveError();
        closed.resolve();
      }, 1000);
      stop = closed.promise.then(async () => {
        clearTimeout(deadline);
        source.disconnect();
        node.disconnect();
        node.port.close();
        release();
        await audio.close().catch(() => undefined);
        await writing;
        await archive.seal({ id, status }).catch(() => {
          failure ??= saveError();
        });
      });
      return stop;
    };

    node.port.onmessage = ({ data }: MessageEvent<Float32Array | "sealed">) => {
      if (data === "sealed") {
        closed.resolve();
        return;
      }
      if (storageFailed) return;
      if (pending >= MAX_PENDING_CHUNKS) {
        storageFailed = true;
        void halt("interrupted", saveError());
        return;
      }
      const index = sequence++;
      pending++;
      writing = writing.then(async () => {
        try {
          if (storageFailed && chunks.length !== index) return;
          const pcm = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          await archive.append({ id, sequence: index, pcm });
          chunks.push(data);
        } catch {
          storageFailed = true;
          void halt("interrupted", saveError());
        } finally {
          pending--;
        }
      });
    };
    node.addEventListener("processorerror", () => {
      closed.resolve();
      void halt("interrupted", new Error("録音中に問題が発生しました。"));
    });
    for (const track of tracks) {
      track.addEventListener(
        "ended",
        () => {
          void halt("interrupted", new Error("録音中にマイクの接続が切れました。"));
        },
        { once: true },
      );
    }
    const timeout = setTimeout(() => {
      void halt("interrupted", new Error("録音は5分までです。内容を分けて話してください。"));
    }, MAX_DURATION_MS);

    node.connect(audio.destination);
    source.connect(node);
    const prepared = speech.prepare("ja-JP").catch(() => null);
    const transcribe = async () => {
      await halt("finished");
      if (status === "cancelled") throw new DOMException("録音を取り消しました。", "AbortError");
      if (failure) throw failure;
      const preparation = await prepared;
      if (!preparation?.ok) throw new Error("日本語の文字起こしを準備できませんでした。");
      const pcm = await toSpeechPcm(chunks, rate);
      if (pcm.length === 0) return "";
      const transcript = await speech
        .transcribe({
          locale: preparation.value,
          pcm: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
        })
        .catch(() => null);
      if (!transcript?.ok) throw new Error("文字起こしができませんでした。");
      return cleanJapaneseSpeech(
        repairJapaneseProsody(transcript.value, transcript.timings ?? [], pcm).trim(),
      );
    };

    return {
      finish: () => (finished ??= transcribe()),
      cancel: () => {
        void halt("cancelled");
      },
    };
  }
}
