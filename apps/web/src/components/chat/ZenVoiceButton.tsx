import { useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
  MicIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../../env";
import { cn, isMacPlatform } from "~/lib/utils";
import { getNagiGateState } from "../../voice/nagiGate";
import { startZenSpeech } from "../../voice/recordZenSpeech";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The voice-only control runs in the macOS desktop app; web and other OSes keep typing. */
export const zenVoiceSupported =
  isElectron && typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

/** What the caller pins when recording starts, so the transcript goes where the user was. */
type ZenVoicePrepare<T> = () =>
  | { readonly ok: true; readonly target: T }
  | { readonly ok: false; readonly reason: string };

/**
 * Hands the transcript to the existing send path. Resolves with a readable reason when it
 * refused to send; otherwise T3's own send feedback reports what happened.
 */
type ZenVoiceDeliver<T> = (text: string, target: T) => Promise<string | null>;

type ZenSpeechSession = { finish(): Promise<string>; cancel(): void };

/** How long the "it arrived" check stays before the control quietly returns to idle. */
const RECEIVED_MS = 2500;

type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | { readonly kind: "recording" }
  | { readonly kind: "finishing" }
  | { readonly kind: "received" }
  | { readonly kind: "notice"; readonly text: string; readonly error: boolean };

/**
 * T3 Zen voice-only control: click to record, click again to stop and send, x to cancel.
 * Works without VoiceBar. Nothing is sent when the transcript is empty, the recording was
 * cancelled, the control unmounted, or `deliver` refuses.
 */
export function ZenVoiceButton<T>({
  prepare,
  deliver,
  deliverDuringRest,
  className,
}: {
  prepare: ZenVoicePrepare<T>;
  deliver: ZenVoiceDeliver<T>;
  /**
   * Rest mode sends through the same model router as normal use. The local inbox only takes
   * the transcript when this refuses or fails, so a spoken request is never dropped.
   */
  deliverDuringRest?: (text: string) => Promise<string | null>;
  className?: string;
}) {
  const gt = useGT();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const sessionRef = useRef<ZenSpeechSession | null>(null);
  const targetRef = useRef<
    { readonly kind: "rest" } | { readonly kind: "thread"; readonly value: T } | null
  >(null);
  const mountedRef = useRef(false);
  const receivedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Unmounting drops the recording or transcription in flight; nothing is delivered later.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Unmount must release the microphone: cancel the recording or transcription in flight so nothing is delivered later.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (receivedTimerRef.current) clearTimeout(receivedTimerRef.current);
      sessionRef.current?.cancel();
      sessionRef.current = null;
      targetRef.current = null;
    };
  }, []);

  const notice = (text: string, error: boolean) => setPhase({ kind: "notice", text, error });

  const start = async () => {
    if (receivedTimerRef.current) clearTimeout(receivedTimerRef.current);
    receivedTimerRef.current = null;
    setPhase({ kind: "starting" });
    const gate = await getNagiGateState().catch(() => null);
    if (!mountedRef.current) return;
    if (gate?.mode === "write_only") {
      targetRef.current = { kind: "rest" };
    } else {
      const prepared = prepare();
      if (!prepared.ok) {
        notice(prepared.reason, true);
        return;
      }
      targetRef.current = { kind: "thread", value: prepared.target };
    }
    let session: ZenSpeechSession;
    try {
      session = await startZenSpeech();
    } catch (error) {
      targetRef.current = null;
      if (mountedRef.current) notice(gt`Could not start recording: ${describe(error)}`, true);
      return;
    }
    if (!mountedRef.current) {
      session.cancel();
      return;
    }
    sessionRef.current = session;
    setPhase({ kind: "recording" });
  };

  const finish = async () => {
    const session = sessionRef.current;
    const target = targetRef.current;
    if (!session || !target) return;
    // The session stays in the ref while transcribing so an unmount can still cancel it.
    setPhase({ kind: "finishing" });
    let text: string;
    try {
      text = (await session.finish()).trim();
    } catch (error) {
      if (sessionRef.current === session) sessionRef.current = null;
      targetRef.current = null;
      if (mountedRef.current) notice(gt`Transcription failed: ${describe(error)}`, true);
      return;
    }
    if (!mountedRef.current || sessionRef.current !== session) return;
    sessionRef.current = null;
    targetRef.current = null;
    if (text.length === 0) {
      notice(gt`Heard nothing, so nothing was sent`, false);
      return;
    }
    let refused: string | null;
    try {
      const routed =
        target.kind === "rest" && deliverDuringRest !== undefined
          ? await deliverDuringRest(text).catch(() => false as const)
          : false;
      const queued =
        routed === null ||
        (await window.desktopBridge?.nagiGate?.queueVoiceDuringRest({
          text,
          recordedDuringRest: target.kind === "rest",
        }));
      if (queued) refused = null;
      else if (target.kind === "thread") refused = await deliver(text, target.value);
      else refused = gt`Failed to send message.`;
    } catch (error) {
      refused = describe(error);
    }
    if (!mountedRef.current) return;
    if (refused !== null) {
      notice(refused, true);
      return;
    }
    // Delivery is silent elsewhere; show a clear "it arrived" check before going quiet again.
    setPhase({ kind: "received" });
    receivedTimerRef.current = setTimeout(() => {
      receivedTimerRef.current = null;
      if (mountedRef.current) setPhase({ kind: "idle" });
    }, RECEIVED_MS);
  };

  const cancel = () => {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    targetRef.current = null;
    notice(gt`Cancelled, nothing was sent`, false);
  };

  const recording = phase.kind === "recording";
  const busy = phase.kind === "starting" || phase.kind === "finishing";
  const received = phase.kind === "received";
  const failed = phase.kind === "notice" && phase.error;
  const mainLabel = recording ? gt`Stop and send` : gt`Speak`;
  const cancelLabel = gt`Cancel recording`;

  return (
    <div className={cn("flex flex-col items-center gap-2 py-2", className)}>
      <div className="flex items-center gap-2">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={mainLabel}
              aria-pressed={recording}
              aria-busy={busy}
              disabled={busy}
              onClick={() => void (recording ? finish() : start())}
              className={cn(
                "inline-flex size-12 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                recording
                  ? "bg-destructive text-white"
                  : received
                    ? "bg-success text-white"
                    : "bg-foreground text-background hover:opacity-90",
              )}
            />
          }
          label={mainLabel}
        >
          {busy ? (
            <LoaderCircleIcon className="size-5 animate-spin" />
          ) : recording ? (
            <SquareIcon className="size-5" />
          ) : received ? (
            <CircleCheckIcon className="size-6" />
          ) : failed ? (
            <CircleAlertIcon className="size-5" />
          ) : (
            <MicIcon className="size-5" />
          )}
        </SharedTooltipTrigger>
        {recording ? (
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={cancelLabel}
                onClick={cancel}
                className="inline-flex size-9 items-center justify-center rounded-full bg-muted text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
            label={cancelLabel}
          >
            <XIcon className="size-4" />
          </SharedTooltipTrigger>
        ) : null}
      </div>
      <p
        role="status"
        aria-live="polite"
        className={cn(
          "max-w-md text-center text-base",
          phase.kind === "notice" && phase.error ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {phase.kind === "recording"
          ? gt`Listening, click again to send`
          : phase.kind === "finishing"
            ? gt`Transcribing`
            : received
              ? gt`Received`
              : phase.kind === "notice"
                ? phase.text
                : null}
      </p>
    </div>
  );
}

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}
