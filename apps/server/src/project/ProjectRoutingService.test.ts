import { assert, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ModelSelection,
  type Project,
  type ProjectRoutePromptInput,
  type ProjectRoutePromptResult,
  ProjectId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { TestClock } from "effect/testing";

import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectRoutingService from "./ProjectRoutingService.ts";
import * as ProjectService from "./ProjectService.ts";

type ClassifyPrompt = ProjectRoutingService.ProjectRoutingClassifier["Service"]["classifyPrompt"];
type ListPage = ProjectService.ProjectService["Service"]["listPage"];

const now = "2026-12-04T00:00:00.000Z";
const noRoute = {
  projectId: null,
  projectTitle: null,
  workspaceMode: "local",
  confidence: "none",
  reason: null,
} satisfies ProjectRoutePromptResult;

const project = (id: string, fields: Partial<Project> = {}): Project => ({
  id: ProjectId.make(id),
  title: id,
  workspaceRoot: `/projects/${id}`,
  defaultModelSelection: null,
  scripts: [],
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
  ...fields,
});

const repository = (owner: string, name: string) => ({
  canonicalKey: `github.com/${owner}/${name}`,
  displayName: `${owner}/${name}`,
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: `git@github.com:${owner}/${name}.git`,
  },
  owner,
  name,
});

const noFiles = Layer.merge(Path.layer, FileSystem.layerNoop({}));

const setup = (
  projects: ReadonlyArray<Project>,
  options: {
    readonly classifyPrompt?: ClassifyPrompt;
    readonly classifierLayer?: Layer.Layer<ProjectRoutingService.ProjectRoutingClassifier>;
    readonly scratchIds?: ReadonlyArray<ProjectId>;
    readonly listPage?: ListPage;
    readonly platformLayer?: Layer.Layer<FileSystem.FileSystem | Path.Path>;
  } = {},
) => {
  const classifyPrompt = vi.fn<ClassifyPrompt>(
    options.classifyPrompt ?? (() => Effect.succeed({ projectId: null, reason: null })),
  );
  const listPage = vi.fn<ListPage>(
    options.listPage ?? (() => Effect.succeed({ projects, nextCursor: null })),
  );
  const layer = ProjectRoutingService.layer.pipe(
    Layer.provide([
      Layer.mock(ProjectService.ProjectService)({ listPage }),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: (id) => Effect.succeed(options.scratchIds?.includes(id) ?? false),
      }),
      options.classifierLayer ??
        Layer.succeed(ProjectRoutingService.ProjectRoutingClassifier, { classifyPrompt }),
    ]),
    Layer.provide(options.platformLayer ?? noFiles),
  );
  return { layer, classifyPrompt, listPage };
};

const route = Effect.fn("ProjectRoutingService.test/route")(function* (
  input: ProjectRoutePromptInput,
) {
  const routing = yield* ProjectRoutingService.ProjectRoutingService;
  return yield* routing.route(input);
});

it.effect("matches a GitHub PR URL before names and ignores casing", () =>
  Effect.gen(function* () {
    const { canonicalKey, locator } = repository("iacc", "enepi-call-center-terraform");
    const target = project("Terraform", { repositoryIdentity: { canonicalKey, locator } });
    const decoy = project("Reviews", {
      repositoryIdentity: repository("other", "enepi-call-center-terraform"),
    });
    const { layer, classifyPrompt } = setup([target, decoy]);
    const result = yield* route({
      prompt: "Reviews: check (https://github.com/IACC/enepi-call-center-terraform/pull/123).",
    }).pipe(Effect.provide(layer));
    assert.deepEqual(result, {
      projectId: target.id,
      projectTitle: target.title,
      workspaceMode: "worktree",
      confidence: "deterministic",
      reason: "Matched repository reference.",
    });
    assert.equal(classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("matches owner/repo, display name, and canonical key aliases across project pages", () =>
  Effect.gen(function* () {
    const target = project("Infra", {
      defaultThreadEnvMode: "local",
      repositoryIdentity: { ...repository("team", "infra"), displayName: "legacy/infra" },
    });
    const firstPage = project("Other");
    const { layer, classifyPrompt, listPage } = setup([], {
      listPage: ({ cursor }) =>
        cursor === 0
          ? Effect.succeed({ projects: [firstPage], nextCursor: 100 })
          : Effect.succeed({ projects: [target], nextCursor: null }),
    });
    for (const reference of [
      "TEAM/INFRA",
      "legacy/infra",
      "github.com/team/infra",
      "git://github.com/team/infra.git",
    ]) {
      const result = yield* route({ prompt: `Check ${reference}.` }).pipe(Effect.provide(layer));
      assert.equal(result.projectId, target.id);
      assert.equal(result.workspaceMode, "local");
      assert.equal(result.confidence, "deterministic");
    }
    assert.deepEqual(listPage.mock.calls.slice(0, 2), [
      [{ cursor: 0, limit: 100 }],
      [{ cursor: 100, limit: 100 }],
    ]);
    assert.equal(classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("matches complete project titles, repository names, and workspace basenames", () =>
  Effect.gen(function* () {
    const title = project("title", { title: "Billing Console", defaultThreadEnvMode: "worktree" });
    const basename = project("base", { workspaceRoot: "/projects/folder-only" });
    const repo = project("repo", { repositoryIdentity: repository("team", "api-gateway") });
    const { layer, classifyPrompt } = setup([title, basename, repo]);

    for (const [prompt, target, mode] of [
      ["Update the BILLING CONSOLE.", title, "worktree"],
      ["Update (folder-only).", basename, "local"],
      ["Update API-Gateway.", repo, "worktree"],
    ] as const) {
      const result = yield* route({ prompt }).pipe(Effect.provide(layer));
      assert.equal(result.projectId, target.id);
      assert.equal(result.workspaceMode, mode);
      assert.equal(result.confidence, "deterministic");
    }
    assert.equal(classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("highlights only the projects tied at the strongest deterministic match", () =>
  Effect.gen(function* () {
    const left = project("Left", { repositoryIdentity: repository("team", "shared") });
    const right = project("Right", { repositoryIdentity: repository("team", "shared") });
    const other = project("Unrelated");
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "routing-model",
    } satisfies ModelSelection;
    const { layer, classifyPrompt } = setup([left, right, other], {
      classifyPrompt: () =>
        Effect.succeed({ projectId: right.id, reason: "The request identifies Right." }),
    });

    const prompt = "Compare team/shared checkouts for Unrelated.";
    const result = yield* route({ prompt, modelSelection }).pipe(Effect.provide(layer));
    assert.deepEqual(result, {
      projectId: right.id,
      projectTitle: right.title,
      workspaceMode: "worktree",
      confidence: "model",
      reason: "The request identifies Right.",
    });
    const classifierInput = classifyPrompt.mock.calls[0]?.[0];
    assert.equal(classifierInput?.prompt, prompt);
    assert.deepEqual(classifierInput?.modelSelection, modelSelection);
    assert.deepEqual(
      classifierInput?.candidates.map(({ projectId, deterministicMatch }) => [
        projectId,
        deterministicMatch,
      ]),
      [
        [left.id, true],
        [right.id, true],
        [other.id, false],
      ],
    );
  }),
);

it.effect("returns no route for general chat, name substrings, and unrelated repository refs", () =>
  Effect.gen(function* () {
    const { layer, classifyPrompt } = setup([
      project("App", { repositoryIdentity: repository("team", "app") }),
    ]);
    for (const prompt of [
      "Can you help me write a birthday card?",
      "Happy application day! Look at app.json and app-tools.",
      "Review unrelated/app.",
      "Review https://github.com/unrelated/app/issues/3",
      "Review https://example.org/team/app",
    ]) {
      assert.deepEqual(yield* route({ prompt }).pipe(Effect.provide(layer)), noRoute);
    }
    assert.equal(classifyPrompt.mock.calls.length, 5);
    assert.ok(
      classifyPrompt.mock.calls.every(([input]) =>
        input.candidates.every((candidate) => !candidate.deterministicMatch),
      ),
    );
  }),
);

it.effect("skips project discovery and classification for blank prompts and slash commands", () =>
  Effect.gen(function* () {
    const { layer, classifyPrompt, listPage } = setup([project("App")]);
    for (const prompt of ["", "  \n  ", "  /review App"]) {
      assert.deepEqual(yield* route({ prompt }).pipe(Effect.provide(layer)), noRoute);
    }
    assert.equal(listPage.mock.calls.length, 0);
    assert.equal(classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("excludes scratch, archived, and deleted projects, including when none are left", () =>
  Effect.gen(function* () {
    const scratch = project("Scratch");
    const archived = project("Archived", { archivedAt: now });
    const deleted = project("Deleted", { deletedAt: now });
    const active = project("Active");
    const inactive = [scratch, archived, deleted];

    const available = setup([...inactive, active], {
      scratchIds: [scratch.id],
      classifyPrompt: () => Effect.succeed({ projectId: archived.id, reason: "Stale choice" }),
    });
    assert.deepEqual(
      yield* route({ prompt: "Scratch, Archived and Deleted." }).pipe(
        Effect.provide(available.layer),
      ),
      noRoute,
    );
    assert.deepEqual(
      available.classifyPrompt.mock.calls[0]?.[0].candidates.map(
        (candidate) => candidate.projectId,
      ),
      [active.id],
    );
    const unavailable = setup(inactive, { scratchIds: [scratch.id] });
    assert.deepEqual(
      yield* route({ prompt: "Fix a bug" }).pipe(Effect.provide(unavailable.layer)),
      noRoute,
    );
    assert.equal(unavailable.classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("returns no route for an unknown classifier ID, a typed failure, or a defect", () =>
  Effect.gen(function* () {
    for (const classifyPrompt of [
      () => Effect.succeed({ projectId: "unknown", reason: "Guess" }),
      () =>
        Effect.fail(
          new ProjectRoutingService.ProjectRoutingClassifierError({
            cause: "provider unavailable",
          }),
        ),
      () => {
        throw new Error("classifier threw before returning an Effect");
      },
    ] satisfies ReadonlyArray<ClassifyPrompt>) {
      const { layer } = setup([project("App")], { classifyPrompt });
      assert.deepEqual(yield* route({ prompt: "Fix a bug" }).pipe(Effect.provide(layer)), noRoute);
    }
  }),
);

it.effect("fails open and cancels the classifier after four seconds", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const { layer } = setup([project("App")], {
      classifyPrompt: () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
    });
    const fiber = yield* route({ prompt: "Fix a bug" }).pipe(
      Effect.provide(layer),
      Effect.forkChild,
    );
    yield* Deferred.await(started);
    yield* TestClock.adjust("4 seconds");
    assert.deepEqual(yield* Fiber.join(fiber), noRoute);
    yield* Deferred.await(interrupted);
  }),
);

it.effect("fails open when project discovery fails", () =>
  Effect.gen(function* () {
    const { layer, classifyPrompt } = setup([], {
      listPage: () =>
        Effect.fail(
          new ProjectService.ProjectOperationError({
            operation: "list-projects",
            cause: "store unavailable",
          }),
        ),
    });
    assert.deepEqual(yield* route({ prompt: "Fix a bug" }).pipe(Effect.provide(layer)), noRoute);
    assert.equal(classifyPrompt.mock.calls.length, 0);
  }),
);

it.effect("reads a bounded AGENTS.md snippet and falls back to CLAUDE.md or no context", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const agents = project("First", { workspaceRoot: path.join(root, "agents") });
    const claude = project("Second", { workspaceRoot: path.join(root, "claude") });
    const missing = project("Third", { workspaceRoot: path.join(root, "missing") });

    const snippet = "エネピ".repeat(133) + "が";
    yield* fs.makeDirectory(agents.workspaceRoot);
    yield* fs.writeFileString(
      path.join(agents.workspaceRoot, "AGENTS.md"),
      snippet + "extra".repeat(1000),
    );
    yield* fs.writeFileString(path.join(agents.workspaceRoot, "CLAUDE.md"), "unused fallback");
    yield* fs.makeDirectory(claude.workspaceRoot);
    yield* fs.makeDirectory(path.join(claude.workspaceRoot, "AGENTS.md"));
    yield* fs.writeFileString(path.join(claude.workspaceRoot, "CLAUDE.md"), "エコアのシステム");

    const { layer, classifyPrompt } = setup([agents, claude, missing], {
      platformLayer: NodeServices.layer,
      classifyPrompt: ({ candidates }) =>
        Effect.succeed({
          projectId:
            candidates.find((candidate) => candidate.instructions?.includes("エコア"))?.projectId ??
            null,
          reason: "Product name",
        }),
    });
    const result = yield* route({ prompt: "エコアの設定を調べて" }).pipe(Effect.provide(layer));
    assert.equal(result.projectId, claude.id);
    assert.equal(result.confidence, "model");
    assert.deepEqual(
      classifyPrompt.mock.calls[0]?.[0].candidates.map((candidate) => candidate.instructions),
      [snippet, "エコアのシステム", null],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reads an internal CLAUDE.md symlink but excludes links outside the workspace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const linked = project("Linked", { workspaceRoot: path.join(root, "linked") });
    const external = project("External", { workspaceRoot: path.join(root, "external") });
    yield* fs.makeDirectory(path.join(linked.workspaceRoot, "docs"), { recursive: true });
    yield* fs.makeDirectory(external.workspaceRoot);
    yield* fs.writeFileString(path.join(linked.workspaceRoot, "docs", "AGENTS.md"), "エコア");
    yield* fs.writeFileString(path.join(root, "outside.md"), "Outside the workspace");
    yield* fs.symlink(path.join("docs", "AGENTS.md"), path.join(linked.workspaceRoot, "CLAUDE.md"));
    yield* fs.symlink(
      path.join(root, "outside.md"),
      path.join(external.workspaceRoot, "CLAUDE.md"),
    );

    const { layer, classifyPrompt } = setup([linked, external], {
      platformLayer: NodeServices.layer,
    });
    yield* route({ prompt: "エコアの件" }).pipe(Effect.provide(layer));
    assert.deepEqual(
      classifyPrompt.mock.calls[0]?.[0].candidates.map((candidate) => candidate.instructions),
      ["エコア", null],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const textGeneratorId = ProviderInstanceId.make("routing-text");

const liveClassifier = (response?: (prompt: string) => string) =>
  ProjectRoutingService.layerClassifier.pipe(
    Layer.provide([
      ServerSettings.layerTest(
        response === undefined
          ? {}
          : {
              textGenerationModelSelection: { instanceId: textGeneratorId, model: "utility-model" },
              textGenerators: {
                [textGeneratorId]: {
                  kind: "openaiCompatible",
                  baseUrl: "https://model.example/v1",
                },
              },
            },
      ),
      Layer.mock(TextGenerators.TextGenerators)({
        runner: (id) =>
          Effect.succeed(
            id === textGeneratorId && response !== undefined
              ? (request) =>
                  TextGenerationOperations.decodeJsonReply(
                    request,
                    "Test generator",
                    response(request.prompt),
                  )
              : undefined,
          ),
      }),
    ]),
    Layer.orDie,
  );

it.effect(
  "routes Japanese voice prompts on unique instruction keywords and leaves ambiguous prompts in scratch",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const left = project("Infrastructure", { workspaceRoot: path.join(root, "infra") });
      const right = project("Customer tools", { workspaceRoot: path.join(root, "tools") });
      yield* fs.makeDirectory(left.workspaceRoot);
      yield* fs.makeDirectory(right.workspaceRoot);
      yield* fs.writeFileString(
        path.join(left.workspaceRoot, "AGENTS.md"),
        "エネピのコールセンターの Terraform",
      );
      yield* fs.writeFileString(
        path.join(right.workspaceRoot, "AGENTS.md"),
        "エコアのコールセンターと Terraform",
      );
      const { layer } = setup([left, right], {
        platformLayer: NodeServices.layer,
        classifierLayer: liveClassifier(),
      });
      for (const [prompt, id] of [
        ["エネピのコールセンターのTerraformで適用結果を見て", left.id],
        ["エコアの件を確認して", right.id],
        ["エネピとエコアを比べて", null],
        ["コールセンターの Terraform を見て", null],
        ["この設定を見て", null],
      ] as const) {
        const routed = yield* route({ prompt }).pipe(Effect.provide(layer));
        assert.equal(routed.projectId, id);
        assert.equal(routed.confidence, id === null ? "none" : "deterministic");
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "accepts a configured text generator's candidate and falls back on empty or invalid output",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const first = project("Infrastructure", { workspaceRoot: path.join(root, "infra") });
      const second = project("Customer tools", { workspaceRoot: path.join(root, "tools") });
      yield* fs.makeDirectory(first.workspaceRoot);
      yield* fs.writeFileString(
        path.join(first.workspaceRoot, "AGENTS.md"),
        "エネピの運用手順。Unrelated instruction content.",
      );
      for (const [reply, target, confidence] of [
        ['{"candidate": 2}', second.id, "model"],
        ['{"candidate": null}', first.id, "deterministic"],
        ['{"candidate": 99}', first.id, "deterministic"],
        ["invalid reply", first.id, "deterministic"],
      ] as const) {
        const generate = vi.fn((prompt: string) => {
          assert.ok(prompt.includes("エネピ"));
          assert.ok(!prompt.includes("Unrelated instruction content"));
          return reply;
        });
        const { layer } = setup([first, second], {
          platformLayer: NodeServices.layer,
          classifierLayer: liveClassifier(generate),
        });
        const routed = yield* route({ prompt: "エネピの件" }).pipe(Effect.provide(layer));
        assert.equal(routed.projectId, target);
        assert.equal(routed.confidence, confidence);
        assert.equal(generate.mock.calls.length, 1);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
