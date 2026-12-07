import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, onTestFinished } from "vite-plus/test";
import { DraftId } from "../../composerDraftStore";
import {
  clearPendingComposerSendsEnvironment,
  readPendingComposerSend,
  updatePendingComposerSend,
  writePendingComposerSend,
  type ComposerJournalTurn,
  type PendingComposerSend,
} from "./composerSendJournal";

it("recovers the submitted text, file bytes and IDs before receipt and removes only acknowledged sends", async () => {
  const environmentId = EnvironmentId.make("journal-test");
  const source = scopeThreadRef(environmentId, ThreadId.make("journal-first"));
  const otherEnvironmentId = EnvironmentId.make("other-journal-test");
  const otherSource = scopeThreadRef(otherEnvironmentId, ThreadId.make("journal-second"));
  const file = new File(["添付データ"], "notes.txt", { type: "text/plain" });
  const turn: ComposerJournalTurn = {
    commandId: CommandId.make("journal-command"),
    threadId: source.threadId,
    message: {
      messageId: MessageId.make("journal-message"),
      text: "送信直前に確定した本文",
      role: "user",
      attachments: [],
    },
    interactionMode: "default",
    runtimeMode: "full-access",
    dispatchMode: "queue",
  };
  const send: PendingComposerSend = {
    revision: turn.commandId,
    source,
    draftTarget: DraftId.make("journal-draft"),
    usesAttachmentUploads: true,
    attachments: [
      {
        type: "file",
        id: "journal-attachment",
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      },
    ],
    turns: [turn],
  };
  const other = { ...send, source: otherSource };
  onTestFinished(async () => {
    await updatePendingComposerSend(send, []);
    await updatePendingComposerSend(other, []);
  });
  await writePendingComposerSend(send);
  await writePendingComposerSend(other);

  // Each read opens a new database connection and has no live renderer state to consult.
  const recovered = await readPendingComposerSend(source);
  expect(recovered?.turns).toEqual([turn]);
  expect(await recovered?.attachments[0]?.file?.text()).toBe("添付データ");
  await expect(writePendingComposerSend(send)).rejects.toMatchObject({ name: "ConstraintError" });
  await updatePendingComposerSend(send, []);
  expect(await readPendingComposerSend(source)).toBeNull();
  expect((await readPendingComposerSend(otherSource))?.turns).toEqual([turn]);
  await clearPendingComposerSendsEnvironment(environmentId);
  expect(await readPendingComposerSend(otherSource)).not.toBeNull();
  await clearPendingComposerSendsEnvironment(otherEnvironmentId);
  expect(await readPendingComposerSend(otherSource)).toBeNull();
});
