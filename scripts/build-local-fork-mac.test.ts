// @effect-diagnostics nodeBuiltinImport:off - Drives scripts/build-local-fork-mac.sh against isolated SQLite and command fixtures.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const script = NodePath.join(import.meta.dirname, "build-local-fork-mac.sh");
const migrations = NodePath.resolve(
  import.meta.dirname,
  "../apps/server/src/persistence/Migrations",
);
const projection = "orchestration_v2_projection_";

const activity = {
  runs: [
    projection + "runs",
    "055_OrchestrationV2.ts",
    {
      run_id: "run",
      ordinal: 0,
      provider: "fixture",
      requested_at: "now",
    },
  ],
  provider_turns: [
    projection + "provider_turns",
    "055_OrchestrationV2.ts",
    {
      provider_turn_id: "turn",
      provider_thread_id: "provider-thread",
      node_id: "node",
      ordinal: 0,
    },
  ],
  turn_items: [
    projection + "turn_items",
    "055_OrchestrationV2.ts",
    {
      turn_item_id: "item",
      ordinal: 0,
      type: "command_execution",
      updated_at: "now",
    },
  ],
  subagents: [
    projection + "subagents",
    "OrchestrationV2/Subagents.ts",
    {
      subagent_id: "child",
      parent_node_id: "node",
      provider: "fixture",
      origin: "fixture",
      updated_at: "now",
    },
  ],
  runtime_requests: [
    projection + "runtime_requests",
    "055_OrchestrationV2.ts",
    {
      runtime_request_id: "request",
      node_id: "node",
      kind: "approval",
      created_at: "now",
    },
  ],
  outbox: [
    "orchestration_v2_effect_outbox_next",
    "OrchestrationV2/EffectCancellation.ts",
    {
      effect_id: "effect",
      command_id: "command",
      effect_type: "fixture",
      created_at: "now",
      updated_at: "now",
      available_at: "2999-01-01T00:00:00.000Z",
    },
  ],
  workflow_runs: [
    "workflow_runs",
    "110_Workflows.ts",
    {
      run_id: "run",
      workflow: "fixture",
      version: 1,
      engine_tag: "engine",
      idempotency_key: "key",
      title: "fixture",
      started_at: "now",
      updated_at: "now",
    },
  ],
  workflow_steps: [
    "workflow_steps",
    "110_Workflows.ts",
    {
      run_id: "run",
      name: "step",
      kind: "agent",
      started_at: "now",
    },
  ],
} as const;
type Activity = keyof typeof activity;

function tableName(kind: Activity) {
  return activity[kind][0].replace(/_next$/, "");
}

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-zen-test-"));
  const bin = NodePath.join(root, "bin");
  const repo = NodePath.join(root, "repo");
  const copiedScript = NodePath.join(repo, "scripts", NodePath.basename(script));
  const home = NodePath.join(root, "home");
  const t3Home = NodePath.join(root, "t3 home");
  const database = NodePath.join(t3Home, "userdata", "statev2.sqlite");
  const applications = NodePath.join(root, "Applications & Fixtures");
  const installed = NodePath.join(applications, "T3 Zen.app");
  const staged = NodePath.join(applications, "T3 Zen (Next).app");
  const locks = NodePath.join(root, "locks");
  const runtime = NodePath.join(root, "runtime");
  const events = NodePath.join(root, "events");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BASH_ENV: "",
    HOME: home,
    PATH: bin + NodePath.delimiter + process.env.PATH,
    T3CODE_HOME: t3Home,
    T3_ZEN_STATE_DB: database,
    T3_ZEN_APPLICATIONS_DIR: applications,
    T3_ZEN_UPDATER_CACHE_DIR: NodePath.join(root, "cache"),
    T3_ZEN_LOCK_DIR: locks,
    T3_ZEN_SWAP_LABEL: "local.fixture.swap-t3-zen",
    T3_ZEN_SWAP_RUNTIME_DIR: runtime,
    T3_ZEN_SWAP_POLL_SEC: "0.02",
    T3_ZEN_SWAP_QUIET_CHECKS: "4",
    T3_ZEN_QUIT_TIMEOUT_SEC: "1",
    T3_ZEN_BUILD_LOCK_TIMEOUT_SEC: "3",
    T3_ZEN_BUILD_COMMAND: NodePath.join(bin, "fixture-build"),
    FIXTURE_EVENTS: events,
    FIXTURE_ROOT: root,
  };
  const command = (name: string, body: string) =>
    NodeFSP.writeFile(NodePath.join(bin, name), "#!/bin/bash\nset -eu\n" + body, { mode: 0o755 });
  await Promise.all(
    [bin, home, NodePath.dirname(database), NodePath.dirname(copiedScript), applications].map(
      (path) => NodeFSP.mkdir(path, { recursive: true }),
    ),
  );
  await Promise.all([
    NodeFSP.copyFile(script, copiedScript),
    command("node", 'echo "unexpected legacy build" >&2; exit 99\n'),
    command("launchctl", 'printf "launchctl %s\\n" "$*" >> "$FIXTURE_EVENTS"\n'),
    command("osascript", 'printf "quit %s\\n" "$*" >> "$FIXTURE_EVENTS"\n'),
    command("open", 'printf "open %s\\n" "$*" >> "$FIXTURE_EVENTS"\n'),
    NodeFSP.writeFile(events, ""),
  ]);
  const sqlite = (sql: string) =>
    NodeChildProcess.execFileSync("sqlite3", ["-init", "/dev/null", "-bail", database, sql], {
      cwd: repo,
      env,
      encoding: "utf8",
    });
  return {
    root,
    bin,
    repo,
    database,
    applications,
    installed,
    staged,
    locks,
    runtime,
    events,
    env,
    command,
    sqlite,
    async createSchema(...kinds: Activity[]) {
      const definitions = await Promise.all(
        kinds.map(async (kind) => {
          const [table, migration] = activity[kind];
          const source = await NodeFSP.readFile(NodePath.join(migrations, migration), "utf8");
          const start = source.indexOf("CREATE TABLE " + table + " (");
          const end = source.indexOf("\n    )", start);
          if (start < 0 || end < 0) throw new Error("Missing SQLite migration for " + table);
          return source.slice(start, end + "\n    )".length).replace(table, tableName(kind));
        }),
      );
      sqlite(definitions.join(";\n"));
    },
    row(kind: Activity, status: string, columns = {}) {
      return insertRow(kind, status, columns);
    },
    run(...args: string[]) {
      return NodeChildProcess.spawnSync("/bin/bash", [copiedScript, ...args], {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 5000,
      });
    },
    async [Symbol.asyncDispose]() {
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

function insertRow(
  kind: Activity,
  status: string,
  columns: Record<string, string | number | null>,
) {
  const row = {
    ...(!kind.startsWith("workflow_") ? { thread_id: "thread" } : {}),
    ...(!kind.startsWith("workflow_") ? { payload_json: "{}" } : {}),
    ...activity[kind][2],
    status,
    ...columns,
  };
  const values = Object.values(row).map((value) =>
    typeof value === "string" ? "'" + value.replaceAll("'", "''") + "'" : (value ?? "NULL"),
  );
  return (
    "INSERT OR REPLACE INTO " +
    tableName(kind) +
    " (" +
    Object.keys(row).join(", ") +
    ") VALUES (" +
    values.join(", ") +
    ");"
  );
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("fork desktop idle check", () => {
  it("distinguishes missing, older and corrupt databases", async () => {
    await using test = await fixture();
    expect(test.run("--check-idle")).toMatchObject({ status: 0, stdout: "idle\n" });
    await expect(NodeFSP.stat(test.database)).rejects.toMatchObject({ code: "ENOENT" });
    await test.createSchema("runs");
    expect(test.run("--check-idle")).toMatchObject({ status: 0, stdout: "idle\n" });
    await NodeFSP.writeFile(test.database, "this file is not a database");
    expect(test.run("--check-idle")).toMatchObject({ status: 1, stdout: "busy:sqlite_error\n" });
  });

  it("requires read-only SQLite and rejects malformed activity output", async () => {
    await using test = await fixture();
    await test.createSchema("runs");
    const sqlite = NodeChildProcess.execFileSync("/bin/bash", ["-c", "command -v sqlite3"], {
      env: test.env,
      encoding: "utf8",
    }).trim();
    await test.command(
      "sqlite3",
      [
        '[[ "$1" == -readonly && "$2" == -cmd && "$3" == ".timeout 2000" ]] || exit 91',
        '[[ "${!#}" == "PRAGMA query_only = ON;"* ]] || exit 92',
        'printf "readonly\\n" >> "$FIXTURE_EVENTS"',
        'if [[ "${!#}" == *"BEGIN;"* ]]; then printf "10000000\\nruns=0\\n\\n"; exit; fi',
        "exec " + shellQuote(sqlite) + ' "$@"',
      ].join("\n"),
    );
    expect(test.run("--check-idle")).toMatchObject({ status: 1, stdout: "busy:sqlite_error\n" });
    expect(await readEvents(test)).toEqual(["readonly", "readonly"]);
  });

  it("ignores a stale provider turn only when its thread is deleted and its attempt cancelled", async () => {
    await using test = await fixture();
    await test.createSchema("provider_turns");
    test.sqlite(
      test.row("provider_turns", "running", { run_attempt_id: "attempt" }) +
        "CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, deleted_at TEXT);" +
        "CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT, thread_id TEXT, status TEXT);" +
        "INSERT INTO orchestration_v2_projection_threads VALUES ('thread', 'yesterday');" +
        "INSERT INTO orchestration_v2_projection_run_attempts VALUES ('attempt', 'thread', 'cancelled');",
    );
    expect(test.run("--check-idle")).toMatchObject({ status: 0, stdout: "idle\n" });
    test.sqlite("UPDATE orchestration_v2_projection_threads SET deleted_at = NULL;");
    expect(test.run("--check-idle")).toMatchObject({
      status: 1,
      stdout: "busy:provider_turns=1\n",
    });
  });

  it("reports active work across all tables and reads SQLite without modifying it", async () => {
    await using test = await fixture();
    await test.createSchema(
      "runs",
      "provider_turns",
      "turn_items",
      "subagents",
      "runtime_requests",
      "outbox",
      "workflow_runs",
      "workflow_steps",
    );
    const cases: [Activity, string, Record<string, string | number | null>?][] = [
      ["runs", "queued"],
      ["runs", "preparing"],
      ["runs", "starting"],
      ["runs", "running"],
      ["runs", "waiting"],
      ["provider_turns", "running"],
      ["turn_items", "running"],
      ["turn_items", "running", { type: "subagent" }],
      ["turn_items", "pending", { type: "dynamic_tool" }],
      ["subagents", "running"],
      ["runtime_requests", "pending"],
      ["outbox", "pending"],
      ["outbox", "running", { attempt_count: 5 }],
      ["outbox", "pending", { attempt_count: 1, available_at: "2000-01-01T00:00:00.000Z" }],
      ["workflow_runs", "running"],
      ["workflow_steps", "running"],
    ];
    for (const [kind, status, columns] of cases) {
      test.sqlite(test.row(kind, status, columns));
      expect(test.run("--check-idle"), kind + "/" + status).toMatchObject({
        status: 1,
        stdout: "busy:" + kind + "=1\n",
      });
      test.sqlite("DELETE FROM " + tableName(kind));
    }
    test.sqlite(
      [
        ...["completed", "cancelled", "failed", "interrupted"].map((status, ordinal) =>
          test.row("runs", status, { run_id: status, ordinal }),
        ),
        ...["idle", "completed", "cancelled", "failed"].map((status) =>
          test.row("subagents", status, { subagent_id: status }),
        ),
        ...["wait", "sleep", "queue"].map((kind) =>
          test.row("workflow_steps", "running", { name: kind, kind }),
        ),
        test.row("workflow_steps", "running", { ended_at: "now" }),
        test.row("workflow_runs", "running", { ended_at: "now" }),
        test.row("turn_items", "running", { type: "assistant_message" }),
        test.row("outbox", "pending", { attempt_count: 1 }),
      ].join("\n"),
    );
    const before = await NodeFSP.readFile(test.database);
    const mtime = (await NodeFSP.stat(test.database)).mtimeMs;
    const files = await NodeFSP.readdir(NodePath.dirname(test.database));
    expect(test.run("--check-idle")).toMatchObject({ status: 0, stdout: "idle\n" });
    expect(await NodeFSP.readFile(test.database)).toEqual(before);
    expect((await NodeFSP.stat(test.database)).mtimeMs).toBe(mtime);
    expect(await NodeFSP.readdir(NodePath.dirname(test.database))).toEqual(files);

    test.sqlite(test.row("runs", "running") + test.row("provider_turns", "running"));
    expect(test.run("--check-idle")).toMatchObject({
      status: 1,
      stdout: "busy:runs=1,provider_turns=1\n",
    });
  });
});

async function stageFixture(frontmost = false) {
  const test = await fixture();
  await test.createSchema("runs", "provider_turns");
  const legacy = NodePath.join(test.applications, "T3 Code Fork.app");
  // A live helper alone still belongs to the bundle. The other process has
  // the bundle path only as an argument and must never be treated as the app.
  const processList = NodePath.join(test.root, "processes");
  await Promise.all([
    ...[test.installed, test.staged, legacy].map((path) => NodeFSP.mkdir(path)),
    NodeFSP.writeFile(
      processList,
      [
        "42 " +
          test.installed +
          "/Contents/Frameworks/T3 Zen Helper.app/Contents/MacOS/T3 Zen Helper",
        "43 /bin/bash " + legacy + "/Contents/MacOS/legacy",
        "",
      ].join("\n"),
    ),
    test.command("ps", 'cat "$FIXTURE_ROOT/processes"\n'),
    test.command(
      "lsappinfo",
      'if [[ "$1" == front ]]; then echo ASN:0x0-0x1; else echo \'"pid"=' +
        (frontmost ? "42" : "43") +
        ' "name"="front"\'; fi\n',
    ),
  ]);
  await Promise.all([
    NodeFSP.writeFile(NodePath.join(test.installed, "version"), "old"),
    NodeFSP.writeFile(NodePath.join(test.staged, "version"), "new"),
  ]);
  return { ...test, legacy, processList };
}

async function recordGracefulQuit(test: Awaited<ReturnType<typeof stageFixture>>) {
  await test.command(
    "osascript",
    ['printf "quit %s\\n" "$*" >> "$FIXTURE_EVENTS"', ': > "$FIXTURE_ROOT/processes"'].join("\n"),
  );
}

async function readEvents(test: { events: string }) {
  return (await NodeFSP.readFile(test.events, "utf8")).trim().split("\n").filter(Boolean);
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("staged fork desktop swap", () => {
  it.each([false, true])(
    "waits through handoffs and preserves focus (frontmost: %s)",
    async (frontmost) => {
      await using test = await stageFixture(frontmost);
      test.sqlite(test.row("runs", "running"));
      await recordGracefulQuit(test);
      // Advance database state at poll boundaries, independent of machine speed.
      await test.command(
        "sleep",
        [
          '[[ "$1" == 0.02 ]] || exec /bin/sleep "$@"',
          'last=$(cat "$FIXTURE_ROOT/poll" 2>/dev/null || echo 0)',
          "poll=$((last + 1))",
          'printf "%s\\n" "$poll" > "$FIXTURE_ROOT/poll"',
          'printf "poll %s\\n" "$poll" >> "$FIXTURE_EVENTS"',
          'case "$poll" in',
          '  1) sqlite3 "$T3_ZEN_STATE_DB" "DELETE FROM orchestration_v2_projection_runs" ;;',
          '  4) sqlite3 "$T3_ZEN_STATE_DB" ' +
            shellQuote(test.row("provider_turns", "running")) +
            " ;;",
          '  5) sqlite3 "$T3_ZEN_STATE_DB" "DELETE FROM orchestration_v2_projection_provider_turns" ;;',
          "  10) exit 97 ;;",
          "esac",
        ].join("\n"),
      );
      const result = test.run("--run-staged-swap");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("busy:runs=1");
      expect(result.stderr).toContain("busy:provider_turns=1");
      const events = await readEvents(test);
      expect(events.slice(0, 8)).toEqual(Array.from({ length: 8 }, (_, i) => "poll " + (i + 1)));
      expect(events.slice(8)).toEqual([
        expect.stringContaining('tell application "' + test.installed + '" to quit'),
        "open " + (frontmost ? "" : "-g ") + "-a " + test.installed,
        expect.stringMatching(/^launchctl bootout gui\/[0-9]+\/local\.fixture\.swap-t3-zen$/),
      ]);
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe("new");
      await expect(NodeFSP.stat(test.staged)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(NodeFSP.stat(test.legacy)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("rechecks for a new turn under the stage lock before sending quit", async () => {
    await using test = await stageFixture();
    await recordGracefulQuit(test);
    test.env.T3_ZEN_SWAP_QUIET_CHECKS = "2";
    await test.command(
      "lsappinfo",
      [
        '[[ "$1" != front ]] || { echo ASN:0x0-0x1; exit; }',
        'if [[ ! -f "$FIXTURE_ROOT/injected" ]]; then',
        '  [[ -f "$T3_ZEN_LOCK_DIR/stage.lock/pid" ]] || exit 96',
        '  : > "$FIXTURE_ROOT/injected"',
        '  sqlite3 "$T3_ZEN_STATE_DB" ' + shellQuote(test.row("runs", "running")),
        "fi",
        'echo \'"pid"=43 "name"="other"\'',
      ].join("\n"),
    );
    await test.command(
      "sleep",
      [
        '[[ "$1" == 0.02 ]] || exec /bin/sleep "$@"',
        'printf "poll\\n" >> "$FIXTURE_EVENTS"',
        'if [[ -f "$FIXTURE_ROOT/injected" ]]; then',
        '  sqlite3 "$T3_ZEN_STATE_DB" "DELETE FROM orchestration_v2_projection_runs"',
        "fi",
      ].join("\n"),
    );
    const result = test.run("--run-staged-swap");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("busy:runs=1");
    expect((await readEvents(test)).slice(0, 3)).toEqual(["poll", "poll", "poll"]);
    expect((await readEvents(test))[3]).toContain("quit");
  });

  it("swaps after one idle poll when all bundle processes are already gone", async () => {
    await using test = await stageFixture();
    await NodeFSP.writeFile(test.processList, "");
    await test.command("sleep", "exit 95");
    const result = test.run("--run-staged-swap");
    expect(result.status, result.stderr).toBe(0);
    expect(await readEvents(test)).toEqual([
      "open -g -a " + test.installed,
      expect.stringContaining("launchctl bootout"),
    ]);
  });

  it("times out without replacing either bundle if a process stays alive", async () => {
    await using test = await stageFixture();
    test.env.T3_ZEN_SWAP_QUIET_CHECKS = "1";
    const result = test.run("--run-staged-swap");
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "Timed out waiting for T3 Zen to quit cleanly; keeping staged app",
    );
    expect(await readEvents(test)).toEqual([
      expect.stringContaining('tell application "' + test.installed + '" to quit'),
      expect.stringContaining("launchctl bootout"),
    ]);
    expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe("old");
    expect(await NodeFSP.readFile(NodePath.join(test.staged, "version"), "utf8")).toBe("new");
    expect((await NodeFSP.readdir(test.locks)).filter((entry) => entry.endsWith(".lock"))).toEqual(
      [],
    );
  });

  it("exits as a singleton and preserves the existing worker's launchd registration", async () => {
    await using test = await stageFixture();
    await createLock(test.locks, "swap", process.pid);
    const result = test.run("--run-staged-swap");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("already holds the swap lock");
    expect(await readEvents(test)).toEqual([]);
  });
});

function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

async function createLock(root: string, name: string, pid: number) {
  const lock = NodePath.join(root, name + ".lock");
  await NodeFSP.mkdir(lock, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(lock, "pid"), pid + "\n");
}

async function mockBuild(test: Awaited<ReturnType<typeof fixture>>) {
  await Promise.all([
    test.command(
      "fixture-build",
      [
        'mkdir "$FIXTURE_ROOT/building" || exit 92',
        'printf "building %s\\n" "${FIXTURE_BUILD_ID:-build}"',
        'printf "start %s\\n" "${FIXTURE_BUILD_ID:-build}" >> "$FIXTURE_EVENTS"',
        'touch "$1/artifact.zip"',
        'if [[ "${FIXTURE_BUILD_ID:-}" == first ]]; then read -r token < "$FIXTURE_ROOT/release-build"; fi',
        'test -f "$1/artifact.zip"',
        'printf "finish %s\\n" "${FIXTURE_BUILD_ID:-build}" >> "$FIXTURE_EVENTS"',
        'rmdir "$FIXTURE_ROOT/building"',
      ].join("\n"),
    ),
    test.command(
      "PlistBuddy",
      'if [[ "$2" == "Print :CFBundleName" ]]; then printf "%s\\n" "${FIXTURE_BUNDLE_NAME:-T3 Zen}"; fi',
    ),
    test.command("codesign", "exit 0"),
    test.command(
      "ditto",
      [
        'if [[ "$1" == -x ]]; then',
        '  app="$4/T3 Zen.app/Contents"',
        '  mkdir -p "$app/Resources" "$app/Frameworks/T3 Zen Helper.app/Contents/MacOS"',
        '  printf "provider: github\\nowner: pingdotgg\\nrepo: t3code\\n" > "$app/Resources/app-update.yml"',
        '  printf "%s" "${FIXTURE_BUILD_ID:-build}" > "$4/T3 Zen.app/version"',
        '  if [[ "${FIXTURE_SKIP_HELPER:-}" != true ]]; then',
        '    touch "$app/Frameworks/T3 Zen Helper.app/Contents/MacOS/T3 Zen Helper"',
        '    chmod +x "$app/Frameworks/T3 Zen Helper.app/Contents/MacOS/T3 Zen Helper"',
        "  fi",
        "else",
        '  [[ "$2" == "$T3_ZEN_APPLICATIONS_DIR/.T3 Zen (Staging."*").app" ]] || exit 93',
        '  cp -R "$1" "$2"',
        "fi",
      ].join("\n"),
    ),
  ]);
}

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "fork desktop build locks and staging",
  () => {
    it.each([
      ["FIXTURE_BUNDLE_NAME", "T3 Code (Beta)", "Unexpected CFBundleName"],
      ["FIXTURE_SKIP_HELPER", "true", "Missing executable helper"],
    ])("rejects a mismatched macOS bundle (%s) before staging", async (key, value, error) => {
      await using test = await fixture();
      await mockBuild(test);
      await test.command("ps", "exit 0");
      test.env[key] = value;
      expect(test.run("--no-restart")).toMatchObject({
        status: 1,
        stderr: expect.stringContaining(error),
      });
      expect(await NodeFSP.readdir(test.applications)).toEqual([]);
    });

    it("stages while the legacy Beta binary runs and waits for it to quit", async () => {
      await using test = await stageFixture(true);
      await mockBuild(test);
      await NodeFSP.writeFile(
        test.processList,
        "42 /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)\n",
      );
      await recordGracefulQuit(test);
      const build = test.run("--restart");
      expect(build.status, build.stderr).toBe(0);
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe("old");
      const swap = test.run("--run-staged-swap");
      expect(swap.status, swap.stderr).toBe(0);
      expect(await readEvents(test)).toContainEqual(
        expect.stringContaining('tell application "/Applications/T3 Code (Beta).app" to quit'),
      );
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe(
        "build",
      );
    });

    it("reports live build/stage locks together with active work", async () => {
      await using test = await fixture();
      await test.createSchema("runs");
      test.sqlite(test.row("runs", "running"));
      for (const name of ["build", "stage"]) await createLock(test.locks, name, process.pid);
      expect(test.run("--check-idle")).toMatchObject({
        status: 1,
        stdout: "busy:build_lock,stage_lock,runs=1\n",
      });
    });

    it("reclaims a dead build PID and serializes two builds through installation", async () => {
      await using test = await fixture();
      await mockBuild(test);
      await test.command("ps", "exit 0");
      const deadPid = Number(
        NodeChildProcess.execFileSync("/bin/bash", ["-c", "echo $$"], {
          encoding: "utf8",
        }),
      );
      await createLock(test.locks, "build", deadPid);
      const releasePath = NodePath.join(test.root, "release-build");
      NodeChildProcess.execFileSync("mkfifo", [releasePath]);
      await using releaseBuild = await NodeFSP.open(releasePath, "r+");
      await test.command(
        "sleep",
        [
          'if [[ "${FIXTURE_BUILD_ID:-}" == second && -d "$FIXTURE_ROOT/building" && ! -f "$FIXTURE_ROOT/notified" ]]; then',
          '  : > "$FIXTURE_ROOT/notified"',
          '  printf "contended\\n" >> "$FIXTURE_EVENTS"',
          '  printf "release\\n" > "$FIXTURE_ROOT/release-build"',
          "fi",
          'exec /bin/sleep "$@"',
        ].join("\n"),
      );
      const first = spawnBuild(test, "first");
      try {
        await first.started;
        const second = spawnBuild(test, "second");
        try {
          await second.started;
          const results = await Promise.all([first.done, second.done]);
          for (const result of results) expect(result.code, result.output).toBe(0);
        } finally {
          second.child.kill();
        }
      } finally {
        if (first.child.exitCode === null) {
          await releaseBuild.write("release\n");
          first.child.kill();
        }
      }
      expect(await readEvents(test)).toEqual([
        "start first",
        "contended",
        "finish first",
        "start second",
        "finish second",
      ]);
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe(
        "second",
      );
      expect(await NodeFSP.readdir(NodePath.join(test.repo, "release"))).toEqual([
        expect.stringMatching(/^local-fork\./),
      ]);
      expect(
        (await NodeFSP.readdir(test.locks)).filter((entry) => entry.endsWith(".lock")),
      ).toEqual([]);
    });

    it("schedules the copied script with isolated launchd paths, without replacing an active worker", async () => {
      await using test = await stageFixture();
      await mockBuild(test);
      const result = test.run("--restart");
      expect(result.status, result.stderr).toBe(0);
      const events = await readEvents(test);
      expect(events.slice(2)).toEqual([
        expect.stringContaining("launchctl bootout"),
        expect.stringContaining("launchctl bootstrap"),
      ]);
      const label = test.env.T3_ZEN_SWAP_LABEL!;
      expect(await NodeFSP.readFile(NodePath.join(test.runtime, label + ".sh"))).toEqual(
        await NodeFSP.readFile(script),
      );
      const plist = await NodeFSP.readFile(NodePath.join(test.runtime, label + ".plist"), "utf8");
      expect(plist).toContain("<string>--run-staged-swap</string>");
      expect(plist).toContain("<key>StandardErrorPath</key>");
      expect(plist).toContain(test.applications.replace("&", "&amp;"));
      expect(plist).toContain(test.database);

      await createLock(test.locks, "swap", process.pid);
      const updated = test.run("--restart");
      expect(updated.status, updated.stderr).toBe(0);
      expect(updated.stdout).toContain("Updated the staged app for the active swap worker");
      expect((await readEvents(test)).slice(events.length)).toEqual([
        "start build",
        "finish build",
      ]);
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe("old");
      expect(await NodeFSP.readFile(NodePath.join(test.staged, "version"), "utf8")).toBe("build");
    });

    it("keeps a manual stage out of a previously scheduled swap", async () => {
      await using test = await stageFixture();
      await mockBuild(test);
      const build = test.run("--no-restart");
      expect(build.status, build.stderr).toBe(0);
      const swap = test.run("--run-staged-swap");
      expect(swap.status, swap.stderr).toBe(0);
      expect(await readEvents(test)).toEqual([
        "start build",
        "finish build",
        expect.stringContaining("launchctl bootout"),
      ]);
      expect(await NodeFSP.readFile(NodePath.join(test.installed, "version"), "utf8")).toBe("old");
      expect(await NodeFSP.readFile(NodePath.join(test.staged, "version"), "utf8")).toBe("build");
    });
  },
);

function spawnBuild(test: Awaited<ReturnType<typeof fixture>>, id: string) {
  const child = NodeChildProcess.spawn(
    "/bin/bash",
    [NodePath.join(test.repo, "scripts", NodePath.basename(script)), "--no-restart"],
    { cwd: test.repo, env: { ...test.env, FIXTURE_BUILD_ID: id } },
  );
  let output = "";
  const started = new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("building " + id + "\n")) resolve();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (!output.includes("building " + id + "\n"))
        reject(new Error(`Build ${id} exited ${code}: ${output}`));
    });
  });
  const done = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
  return { child, started, done };
}
