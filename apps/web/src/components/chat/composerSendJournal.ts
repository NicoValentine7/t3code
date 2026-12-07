import type { CommandId, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerThreadTarget,
} from "../../composerDraftStore";

const DATABASE = "t3code:composer-sends";
const STORE = "pending";

export type ComposerJournalTurn = StartThreadTurnInput & { readonly commandId: CommandId };

export interface PendingComposerSend {
  readonly revision: CommandId;
  readonly source: ScopedThreadRef;
  readonly draftTarget: ComposerThreadTarget;
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
  readonly usesAttachmentUploads: boolean;
  readonly settings?: {
    readonly threadId: StartThreadTurnInput["threadId"];
    readonly createdAt: string;
    readonly branch?: string;
    readonly runtimeMode: StartThreadTurnInput["runtimeMode"];
    readonly interactionMode: StartThreadTurnInput["interactionMode"];
  };
  readonly compact?: ComposerJournalTurn;
  readonly turns: ReadonlyArray<ComposerJournalTurn>;
}

function openJournal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function withJournal<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, result: (value: T) => void) => void,
): Promise<T> {
  const database = await openJournal();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(
        STORE,
        mode,
        mode === "readwrite" ? { durability: "strict" } : undefined,
      );
      let value: T;
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => reject(transaction.error);
      run(transaction.objectStore(STORE), (result) => {
        value = result;
      });
    });
  } finally {
    database.close();
  }
}

export function readPendingComposerSend(
  source: ScopedThreadRef,
): Promise<PendingComposerSend | null> {
  return withJournal("readonly", (store, done) => {
    const request = store.get(scopedThreadKey(source));
    request.onsuccess = () => done((request.result as PendingComposerSend | undefined) ?? null);
  });
}

export function writePendingComposerSend(
  send: PendingComposerSend,
  stageDraft?: () => void,
): Promise<void> {
  let preparationError: unknown;
  return withJournal<void>("readwrite", (store, done) => {
    const key = scopedThreadKey(send.source);
    const request = store.getKey(key);
    request.onsuccess = () => {
      if (request.result !== undefined) {
        preparationError = new DOMException(
          "An outgoing message is already pending.",
          "ConstraintError",
        );
        store.transaction.abort();
        return;
      }
      try {
        // Serialize this draft marker with other writers before their own form can submit.
        stageDraft?.();
        store.add(
          {
            ...send,
            attachments: send.attachments.map((attachment) =>
              attachment.type === "image" ? { ...attachment, previewUrl: "" } : attachment,
            ),
          },
          key,
        );
        done(undefined);
      } catch (error) {
        preparationError = error;
        store.transaction.abort();
      }
    };
  }).catch((error: unknown) => {
    throw preparationError ?? error;
  });
}

export function updatePendingComposerSend(
  send: PendingComposerSend,
  remaining: ReadonlyArray<ComposerJournalTurn>,
  options?: { readonly settingsApplied: true },
): Promise<void> {
  return withJournal("readwrite", (store, done) => {
    const key = scopedThreadKey(send.source);
    const request = store.get(key);
    request.onsuccess = () => {
      const current = request.result as PendingComposerSend | undefined;
      if (current?.revision === send.revision) {
        if (remaining.length === 0) store.delete(key);
        else {
          // An overlapping replay may have recorded more receipts already.
          const pendingIds = new Set(remaining.map((turn) => turn.commandId));
          const { settings, ...record } = current;
          store.put(
            {
              ...record,
              ...(!options?.settingsApplied && settings ? { settings } : {}),
              turns: current.turns.filter((turn) => pendingIds.has(turn.commandId)),
            },
            key,
          );
        }
      }
      done(undefined);
    };
  });
}

export function clearPendingComposerSendsEnvironment(environmentId: EnvironmentId): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return withJournal("readwrite", (store, done) => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        done(undefined);
        return;
      }
      const send = cursor.value as PendingComposerSend;
      if (send.source.environmentId === environmentId) cursor.delete();
      cursor.continue();
    };
  });
}

export function bindComposerJournalAttachments(
  turn: ComposerJournalTurn,
  originals: ReadonlyArray<{ readonly id: string }>,
  attachments: StartThreadTurnInput["message"]["attachments"],
): ComposerJournalTurn {
  const context = remapComposerContextAttachments(
    turn.message.context,
    originals,
    attachments.map((attachment, index) => ({ id: attachment.id ?? originals[index]!.id })),
  );
  return {
    ...turn,
    message: { ...turn.message, attachments, ...(context === undefined ? {} : { context }) },
  };
}
