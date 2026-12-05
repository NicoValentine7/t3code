import { resolveProjectProviderInstanceEnabled, type ScopedProjectRef } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { recommendEntryModel, resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(draftId: DraftId, projectRef: ScopedProjectRef): void {
  const store = useComposerDraftStore.getState();
  if (hasExplicitComposerModelSelection(store.getComposerDraft(draftId))) return;
  store.applyStickyState(draftId);
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  const defaultSelection = settings
    ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
        .defaultModelSelection
    : (project?.defaultModelSelection ?? null);
  const now = Date.now();
  const sticky = store.stickyActiveProvider !== null;
  const automaticSelection =
    !defaultSelection && !sticky && settings
      ? recommendEntryModel(
          providers.filter((provider) =>
            resolveProjectProviderInstanceEnabled(
              settings,
              projectRef.projectId,
              provider.instanceId,
            ),
          ),
          now,
        )?.selection
      : undefined;
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      defaultSelection ??
      (sticky || !settings
        ? null
        : resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)),
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now,
  });
  const selection = resolution.fallback
    ? resolution.selection
    : (defaultSelection ?? automaticSelection);
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
}
