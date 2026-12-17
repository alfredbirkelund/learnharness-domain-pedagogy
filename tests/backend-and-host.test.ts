import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import type {
  PluginAgentKind,
  PluginBackendContext,
  PluginBackendModule,
  PluginInstructions,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  MAX_FOLDER_PATHS,
  NewerSchemaVersionError,
  type PluginStateSnapshot,
  type SessionPedagogySnapshot,
} from "../src/contract.ts";
import { STATE_FILENAME } from "../src/storage.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const VALID_AGENTS = new Set<PluginAgentKind>(["prober", "teacher", "practice"]);

interface MockSessionRecord {
  id: string;
  messages: unknown[];
  folderId?: string;
}

function createMockBackendHost(
  dataDirectory: string,
  sessions: Record<string, MockSessionRecord> = {},
  extraLearning: Record<string, unknown> = {},
) {
  const controller = new AbortController();
  const handlers = new Map<string, (input: unknown) => unknown>();
  const instructions = new Set<PluginInstructions>();
  const emitted: { topic: string; data: unknown }[] = [];
  const listeners = new Set<(event: unknown) => void>();

  const ctx = {
    dataDirectory,
    signal: controller.signal,
    handle(name: string, handler: (input: unknown) => unknown) {
      assert.match(name, /^[a-z0-9][a-z0-9._-]{0,63}$/i);
      assert.equal(handlers.has(name), false, `Duplicate handler: ${name}`);
      handlers.set(name, handler);
      return () => {
        handlers.delete(name);
      };
    },
    registerInstructions(contribution: PluginInstructions) {
      assert.ok(Array.isArray(contribution.agents) && contribution.agents.length > 0);
      for (const agent of contribution.agents) {
        assert.ok(VALID_AGENTS.has(agent), `Unsupported v0.9.2 agent target: ${String(agent)}`);
      }
      assert.equal(typeof contribution.text, "string");
      assert.ok(contribution.text.trim().length > 0, "registerInstructions rejects blank text");
      instructions.add(contribution);
      return () => {
        instructions.delete(contribution);
      };
    },
    events: {
      on(listener: (event: unknown) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      emit(topic: string, data: unknown) {
        emitted.push({ topic, data });
      },
    },
    learning: {
      getSession(id: string) {
        return sessions[id] ?? null;
      },
      ...extraLearning,
    },
  } as unknown as PluginBackendContext;

  const instructionsFor = (agent: PluginAgentKind): string[] =>
    [...instructions].filter((item) => item.agents.includes(agent)).map((item) => item.text);

  return {
    ctx,
    controller,
    handlers,
    instructions,
    emitted,
    listeners,
    instructionsFor,
    fireAppEvent(event: unknown) {
      for (const listener of [...listeners]) listener(event);
    },
    call<T = unknown>(name: string, input?: unknown): T {
      const fn = handlers.get(name);
      assert.ok(fn, `Unknown RPC handler: ${name}`);
      return fn(input) as T;
    },
  };
}

test("backend activates cleanly with legacy passthrough, resolves per-session overrides on turn-started, and persists atomically", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-backend-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const autoSession: MockSessionRecord = {
      id: "chat_auto",
      messages: [
        {
          id: "m_probe",
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "tc1",
              name: "probe_done",
              arguments: {
                assessment: {
                  strands: [{ strand: "hedging", assessment: "Strong algebra, weak regime intuition" }],
                  summary:
                    "Domain Pedagogy Recommendation: primaryProfile=model-conditional, secondaryProfile=applied-quant — Derivatives hedging requires regime assumptions and numerical checks.",
                },
              },
            },
          ],
        },
        {
          id: "m_teach",
          role: "assistant",
          content: [
            {
              type: "text",
              text: "### Assumptions & Regime Box\n- Frictionless continuous delta-hedging\n- Constant volatility $\\sigma$",
            },
          ],
        },
      ],
    };

    const host = createMockBackendHost(dataDir, { chat_auto: autoSession });
    const dispose = activate(host.ctx);

    // Untouched startup: zero instructions registered, zero disk writes.
    assert.equal(host.instructions.size, 0);
    assert.equal(fs.existsSync(dataDir), false);

    const initialState = host.call<PluginStateSnapshot>("get-state");
    assert.deepEqual(initialState.defaults, DEFAULT_PEDAGOGY_CONFIG);
    assert.equal(initialState.revision, 0);
    assert.equal(initialState.version, 2);
    assert.equal(initialState.hostFolderApiSupported, false);
    assert.deepEqual(initialState.hostFolders, []);

    // Configure per-session override for chat_econ (model-conditional + applied-quant at L4).
    const econSnap = host.call<SessionPedagogySnapshot>("set-session-config", {
      sessionId: "chat_econ",
      config: {
        primaryProfile: "model-conditional",
        secondaryProfile: "applied-quant",
        targetDepth: "L4",
        familiarityHint: "working",
      },
    });
    assert.equal(econSnap.hasOverride, true);
    assert.equal(econSnap.isLegacyDefault, false);
    assert.equal(host.instructionsFor("prober").length, 1);
    assert.equal(host.instructionsFor("teacher").length, 1);
    assert.equal(host.instructionsFor("practice").length, 1);
    assert.match(host.instructionsFor("teacher")[0]!, /Assumptions & Regime Box/);
    assert.match(host.instructionsFor("teacher")[0]!, /Secondary Check Primitives: Applied Quant/);
    assert.match(host.instructionsFor("prober")[0]!, /top-down prerequisite deduction/i);

    // Configure chat_auto to auto mode.
    const autoSnap = host.call<SessionPedagogySnapshot>("set-session-config", {
      sessionId: "chat_auto",
      config: {
        primaryProfile: "auto",
        targetDepth: "L4",
        familiarityHint: "auto",
      },
    });
    assert.equal(autoSnap.inferredFromProbe?.primaryProfile, "model-conditional");
    assert.equal(autoSnap.assumptions.length, 1);
    assert.match(autoSnap.assumptions[0]!.markdown, /Constant volatility/);

    // Synchronously switching turns between sessions updates registered instructions per chatId.
    host.fireAppEvent({ type: "turn-started", chatId: "chat_plain" });
    assert.equal(host.instructions.size, 0, "Session without override reverts to legacy passthrough");

    host.fireAppEvent({ type: "turn-started", chatId: "chat_econ" });
    assert.equal(host.instructionsFor("teacher").length, 1);
    assert.match(host.instructionsFor("teacher")[0]!, /Model-Conditional/);

    host.fireAppEvent({ type: "turn-started", chatId: "chat_auto" });
    assert.equal(host.instructionsFor("teacher").length, 1);
    assert.match(host.instructionsFor("teacher")[0]!, /Resolved from Prober's `probe_done` recommendation/);
    assert.match(host.instructionsFor("teacher")[0]!, /Assumptions & Regime Box/);

    // Updating workspace defaults applies to sessions without overrides.
    const nextDefaults = host.call<PluginStateSnapshot>("set-defaults", {
      config: {
        primaryProfile: "mechanistic",
        targetDepth: "L3",
        familiarityHint: "rusty",
      },
    });
    assert.equal(nextDefaults.defaults.primaryProfile, "mechanistic");

    host.fireAppEvent({ type: "turn-started", chatId: "chat_plain" });
    assert.match(host.instructionsFor("teacher")[0]!, /Mechanistic \/ Empirical/);
    assert.match(host.instructionsFor("prober")[0]!, /Fast Refresh Bracketing/);

    // Clearing override returns chat_econ to workspace default.
    const cleared = host.call<SessionPedagogySnapshot>("clear-session-config", {
      sessionId: "chat_econ",
    });
    assert.equal(cleared.hasOverride, false);
    assert.equal(cleared.effective.primaryProfile, "mechanistic");

    // Resetting workspace defaults returns to legacy passthrough.
    host.call("reset-defaults");
    host.fireAppEvent({ type: "turn-started", chatId: "chat_plain" });
    assert.equal(host.instructions.size, 0);

    // Clean teardown removes all registrations and fences RPC calls.
    dispose();
    dispose();
    assert.equal(host.instructions.size, 0);
    assert.equal(host.handlers.size, 0);
    assert.equal(host.listeners.size, 0);

    // Restart reloads persisted overrides from disk cleanly.
    const restarted = createMockBackendHost(dataDir, { chat_auto: autoSession });
    const disposeSecond = activate(restarted.ctx);
    const reloadedState = restarted.call<PluginStateSnapshot>("get-state");
    assert.ok(Object.hasOwn(reloadedState.sessions, "chat_auto"));
    assert.deepEqual(reloadedState.defaults, DEFAULT_PEDAGOGY_CONFIG);
    restarted.controller.abort();
    assert.throws(() => restarted.call("get-state"), /disabled/);
    disposeSecond();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("backend supports Folder Context CRUD, session binding, precedence, syllabus lifecycle, RPC validation, and turn-started routing", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-folders-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const host = createMockBackendHost(dataDir);
    const dispose = activate(host.ctx);

    // Create a Folder Context via upsert-folder.
    const afterCreate = host.call<PluginStateSnapshot>("upsert-folder", {
      folder: {
        folderId: "financial-risk",
        name: "Financial Risk Management",
        pedagogy: {
          primaryProfile: "model-conditional",
          secondaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Always verify convexity signs and basis-point magnitudes.",
        attachedPaths: ["/courses/risk/syllabus.md"],
        syllabusChecklist: [
          {
            id: "mod-1",
            title: "Interest Rate Risk",
            attachedPaths: [],
            status: "active",
          },
        ],
      },
    });
    assert.ok(afterCreate.folders["financial-risk"]);

    // Add & remove folder paths + syllabus items.
    host.call("add-folder-path", {
      folderId: "financial-risk",
      path: "/courses/risk/lectures/04-duration.pdf",
    });
    host.call("upsert-syllabus-item", {
      folderId: "financial-risk",
      item: {
        id: "topic-duration",
        title: "Duration & Convexity",
        parentId: "mod-1",
        attachedPaths: ["/courses/risk/notes/duration-traps.md"],
        status: "queued",
        notes: "Include callable bond negative convexity.",
      },
    });

    // Cycle status queued -> active -> done -> queued -> active.
    let st = host.call<PluginStateSnapshot>("cycle-syllabus-item-status", {
      folderId: "financial-risk",
      itemId: "topic-duration",
    });
    assert.equal(
      st.folders["financial-risk"]!.syllabusChecklist.find((i) => i.id === "topic-duration")?.status,
      "active",
    );
    st = host.call<PluginStateSnapshot>("cycle-syllabus-item-status", {
      folderId: "financial-risk",
      itemId: "topic-duration",
    });
    assert.equal(
      st.folders["financial-risk"]!.syllabusChecklist.find((i) => i.id === "topic-duration")?.status,
      "done",
    );
    st = host.call<PluginStateSnapshot>("cycle-syllabus-item-status", {
      folderId: "financial-risk",
      itemId: "topic-duration",
      status: "active",
    });
    assert.equal(
      st.folders["financial-risk"]!.syllabusChecklist.find((i) => i.id === "topic-duration")?.status,
      "active",
    );

    // Bind chat_frm to financial-risk; inherits folder pedagogy + context!
    const boundSnap = host.call<SessionPedagogySnapshot>("bind-session-folder", {
      sessionId: "chat_frm",
      folderId: "financial-risk",
    });
    assert.equal(boundSnap.folderId, "financial-risk");
    assert.equal(boundSnap.bindingSource, "explicit");
    assert.equal(boundSnap.pedagogySource, "folder");
    assert.equal(boundSnap.hasOverride, false);
    assert.equal(boundSnap.effective.primaryProfile, "model-conditional");
    assert.equal(boundSnap.effective.secondaryProfile, "applied-quant");

    // Verify registered instructions across all 3 agents contain folder context + verified tools + active topic.
    for (const agent of ["prober", "teacher", "practice"] as const) {
      const texts = host.instructionsFor(agent);
      assert.equal(texts.length, 1);
      assert.match(texts[0]!, /Financial Risk Management/);
      assert.match(texts[0]!, /Always verify convexity signs/);
      assert.match(texts[0]!, /\/courses\/risk\/syllabus\.md/);
      assert.match(texts[0]!, /\/courses\/risk\/notes\/duration-traps\.md/);
      assert.match(texts[0]!, /Interest Rate Risk > Duration & Convexity/);
      assert.match(texts[0]!, /`pdf`/);
    }

    // Override pedagogy for chat_frm -> session override beats folder pedagogy while preserving folder materials!
    const overriddenSnap = host.call<SessionPedagogySnapshot>("set-session-config", {
      sessionId: "chat_frm",
      config: {
        primaryProfile: "applied-quant",
        targetDepth: "L5",
        familiarityHint: "exam-polish",
      },
    });
    assert.equal(overriddenSnap.pedagogySource, "session");
    assert.equal(overriddenSnap.hasOverride, true);
    assert.equal(overriddenSnap.effective.primaryProfile, "applied-quant");
    assert.equal(overriddenSnap.folderId, "financial-risk");
    assert.match(host.instructionsFor("teacher")[0]!, /Primary Epistemology: Applied Quant/);
    assert.match(host.instructionsFor("teacher")[0]!, /Financial Risk Management/);

    // Clear session override -> falls back to folder pedagogy (not workspace default)!
    const resetSnap = host.call<SessionPedagogySnapshot>("clear-session-config", {
      sessionId: "chat_frm",
    });
    assert.equal(resetSnap.pedagogySource, "folder");
    assert.equal(resetSnap.hasOverride, false);
    assert.equal(resetSnap.effective.primaryProfile, "model-conditional");

    // Synchronous turn-started routing toggles between unbound session (0 instructions) and folder-bound session!
    host.fireAppEvent({ type: "turn-started", chatId: "chat_unbound" });
    assert.equal(host.instructions.size, 0);

    host.fireAppEvent({ type: "turn-started", chatId: "chat_frm" });
    assert.equal(host.instructions.size, 3);
    assert.match(host.instructionsFor("teacher")[0]!, /Financial Risk Management/);

    // Removing a parent syllabus item reparents its children cleanly without breaking validation.
    const afterRemoveParent = host.call<PluginStateSnapshot>("remove-syllabus-item", {
      folderId: "financial-risk",
      itemId: "mod-1",
    });
    const child = afterRemoveParent.folders["financial-risk"]!.syllabusChecklist.find(
      (i) => i.id === "topic-duration",
    );
    assert.ok(child);
    assert.equal(child.parentId, undefined);

    // No-op cycle-syllabus-item-status (explicit status matching current) must NOT bump revision, emit, or rewrite disk.
    const revBeforeNoop = afterRemoveParent.revision;
    const emittedBeforeNoop = host.emitted.length;
    const diskBeforeNoop = fs.readFileSync(path.join(dataDir, STATE_FILENAME), "utf8");
    const afterNoopCycle = host.call<PluginStateSnapshot>("cycle-syllabus-item-status", {
      folderId: "financial-risk",
      itemId: "topic-duration",
      status: "active",
    });
    assert.equal(afterNoopCycle.revision, revBeforeNoop);
    assert.equal(host.emitted.length, emittedBeforeNoop);
    assert.equal(fs.readFileSync(path.join(dataDir, STATE_FILENAME), "utf8"), diskBeforeNoop);

    // upsert-folder omitting syllabusChecklist on an existing folder preserves its current syllabusChecklist atomically!
    const afterEditOmittingSyllabus = host.call<PluginStateSnapshot>("upsert-folder", {
      folder: {
        folderId: "financial-risk",
        name: "Financial Risk Management (Updated)",
        pedagogy: {
          primaryProfile: "model-conditional",
          secondaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Updated instructions without clobbering syllabus.",
        attachedPaths: ["/courses/risk/syllabus.md"],
      },
    });
    assert.equal(
      afterEditOmittingSyllabus.folders["financial-risk"]!.name,
      "Financial Risk Management (Updated)",
    );
    assert.deepEqual(
      afterEditOmittingSyllabus.folders["financial-risk"]!.syllabusChecklist.map((i) => i.id),
      ["topic-duration"],
    );

    // Strict RPC validation rejects malformed paths, unknown folder IDs, and oversized arrays.
    assert.throws(
      () => host.call("bind-session-folder", { sessionId: "chat_frm", folderId: "unknown-folder" }),
      /Unknown folderId/,
    );
    assert.throws(
      () =>
        host.call("add-folder-path", {
          folderId: "financial-risk",
          path: "/courses/risk/bad\0file.md",
        }),
      /NUL|control/i,
    );
    assert.throws(
      () =>
        host.call("add-folder-path", {
          folderId: "financial-risk",
          path: "/courses/risk/bad\nfile.md",
        }),
      /control/i,
    );
    assert.throws(
      () =>
        host.call("upsert-folder", {
          folder: {
            folderId: "too-many",
            name: "Too Many Paths",
            pedagogy: DEFAULT_PEDAGOGY_CONFIG,
            instructions: "",
            attachedPaths: Array.from({ length: MAX_FOLDER_PATHS + 1 }, (_, i) => `/c/${i}.md`),
            syllabusChecklist: [],
          },
        }),
      /exceeds maximum/i,
    );

    // Deleting a folder cascades cleanly to sessionFolders and clears instructions for the active session.
    const afterDelete = host.call<PluginStateSnapshot>("delete-folder", {
      folderId: "financial-risk",
    });
    assert.equal(afterDelete.folders["financial-risk"], undefined);
    assert.equal(afterDelete.sessionFolders.chat_frm, undefined);
    assert.equal(host.instructions.size, 0);

    dispose();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("backend feature-detects optional future host folder APIs on ctx.learning without reading host files", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-hostfolder-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const host = createMockBackendHost(
      dataDir,
      { chat_in_sidebar: { id: "chat_in_sidebar", messages: [] } },
      {
        getSourceOrganization() {
          return {
            version: 1,
            folders: [
              { id: "folder-quant", name: "Quantitative Finance", parentId: null },
              { id: "bad-ctrl", name: "Evil\x1b[31mFolder\n", parentId: null },
              { id: "long-name", name: "X".repeat(200), parentId: null },
            ],
            placements: {
              chat_in_sidebar: { folderId: "folder-quant" },
            },
          };
        },
      },
    );
    const dispose = activate(host.ctx);

    const state = host.call<PluginStateSnapshot>("get-state");
    assert.equal(state.hostFolderApiSupported, true);
    assert.deepEqual(state.hostFolders, [
      { id: "folder-quant", name: "Quantitative Finance", parentId: null },
      { id: "long-name", name: "X".repeat(120), parentId: null },
    ]);

    host.call("upsert-folder", {
      folder: {
        folderId: "folder-quant",
        name: "Quantitative Finance",
        pedagogy: {
          primaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Check dimensional consistency in every stochastic calculus step.",
        attachedPaths: ["/courses/quant/notes.md"],
        syllabusChecklist: [],
      },
    });

    // Without any explicit sessionFolders entry, turn-started resolves host placement automatically!
    host.fireAppEvent({ type: "turn-started", chatId: "chat_in_sidebar" });
    const snap = host.call<SessionPedagogySnapshot>("get-session-state", {
      sessionId: "chat_in_sidebar",
    });
    assert.equal(snap.bindingSource, "host");
    assert.equal(snap.folderId, "folder-quant");
    assert.equal(snap.pedagogySource, "folder");
    assert.match(host.instructionsFor("teacher")[0]!, /Quantitative Finance/);

    dispose();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("backend refuses activation when saved state has a newer schema version (> 2)", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-schema-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, STATE_FILENAME);
    const original = JSON.stringify({ version: 99, revision: 1 }) + "\n";
    fs.writeFileSync(file, original, "utf8");
    const host = createMockBackendHost(dataDir);
    assert.throws(() => activate(host.ctx), NewerSchemaVersionError);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("built dist/ package satisfies LearnHarness v0.9.2 manifest rules and dist/backend.cjs runs end-to-end", (t) => {
  const distDir = path.join(ROOT, "dist");
  if (!fs.existsSync(path.join(distDir, "backend.cjs"))) {
    t.skip("dist/ not built yet; run npm run build first");
    return;
  }

  const manifestPath = path.join(distDir, "manifest.json");
  const rawManifest = fs.readFileSync(manifestPath);
  assert.ok(rawManifest.length <= 32 * 1024, "manifest.json must be <= 32 KiB");
  const manifest = JSON.parse(rawManifest.toString("utf8")) as Record<string, unknown>;
  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "learnharness-domain-pedagogy");
  assert.match(String(manifest.id), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(manifest.version, "0.2.0");
  assert.equal(manifest.minAppVersion, "0.9.2");
  assert.equal(manifest.main, "main.js");
  assert.equal(manifest.backend, "backend.cjs");
  assert.equal(manifest.styles, "styles.css");
  assert.match(String(manifest.icon), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);

  for (const file of ["main.js", "backend.cjs", "styles.css", "LICENSE", "README.md", "THIRD-PARTY-LICENSES.txt"]) {
    const full = path.join(distDir, file);
    const stat = fs.lstatSync(full);
    assert.equal(stat.isSymbolicLink(), false, `${file} must not be a symlink`);
    assert.equal(stat.isFile(), true, `${file} must be a regular file`);
    assert.ok(stat.size > 0, `${file} must be nonempty`);
  }
  assert.equal(fs.existsSync(path.join(distDir, "data")), false, "dist/ must never contain data/");
  assert.equal(fs.existsSync(path.join(distDir, "node_modules")), false, "dist/ must never contain node_modules/");

  const require = createRequire(import.meta.url);
  const loaded = require(path.join(distDir, "backend.cjs")) as PluginBackendModule;
  assert.equal(typeof loaded.activate, "function");

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-dist-e2e-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const host = createMockBackendHost(dataDir);
    const cleanup = loaded.activate(host.ctx);
    assert.equal(typeof cleanup, "function");
    assert.equal(host.instructions.size, 0);

    host.call("upsert-folder", {
      folder: {
        folderId: "risk-dist",
        name: "Financial Risk Management",
        pedagogy: {
          primaryProfile: "model-conditional",
          secondaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "exam-polish",
        },
        instructions: "Require basis-point calibration.",
        attachedPaths: ["/courses/risk/syllabus.md"],
        syllabusChecklist: [
          {
            id: "dur",
            title: "Duration & Convexity",
            attachedPaths: ["/courses/risk/lectures/04-duration.pdf"],
            status: "active",
          },
        ],
      },
    });
    const snap = host.call<SessionPedagogySnapshot>("bind-session-folder", {
      sessionId: "dist_smoke_econ",
      folderId: "risk-dist",
    });
    assert.equal(snap.folderId, "risk-dist");
    assert.equal(host.instructionsFor("prober").length, 1);
    assert.equal(host.instructionsFor("teacher").length, 1);
    assert.equal(host.instructionsFor("practice").length, 1);
    assert.match(host.instructionsFor("teacher")[0]!, /Assumptions & Regime Box/);
    assert.match(host.instructionsFor("teacher")[0]!, /Devil's-Advocate Oral-Defense/i);
    assert.match(host.instructionsFor("teacher")[0]!, /\/courses\/risk\/lectures\/04-duration\.pdf/);

    (cleanup as () => void)();
    assert.equal(host.instructions.size, 0);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("release ZIP conforms to LearnHarness v0.9.2 strict Community Catalog archive rules", (t) => {
  const zipPath = path.join(ROOT, "release", "learnharness-domain-pedagogy-0.2.0.zip");
  if (!fs.existsSync(zipPath)) {
    t.skip("release ZIP not packaged yet; run npm run package first");
    return;
  }

  const zip = fs.readFileSync(zipPath);
  assert.ok(zip.length >= 22 && zip.length <= 16 * 1024 * 1024);

  const u16 = (at: number) => zip.readUInt16LE(at);
  const u32 = (at: number) => zip.readUInt32LE(at);

  const eocd = zip.length - 22;
  assert.equal(u32(eocd), 0x06054b50, "EOCD signature must be at end with zero comment");
  assert.equal(u16(eocd + 4), 0, "disk number must be 0");
  assert.equal(u16(eocd + 6), 0, "central dir disk must be 0");
  const total = u16(eocd + 10);
  assert.equal(u16(eocd + 8), total);
  assert.ok(total > 0 && total <= 768);
  const cdSize = u32(eocd + 12);
  const cdStart = u32(eocd + 16);
  assert.equal(cdStart + cdSize, eocd);

  let cursor = cdStart;
  let expectedOffset = 0;
  let totalExpanded = 0;
  const files = new Map<string, Buffer>();

  for (let i = 0; i < total; i++) {
    assert.equal(u32(cursor), 0x02014b50);
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const compressed = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameLen = u16(cursor + 28);
    const extraLen = u16(cursor + 30);
    const commentLen = u16(cursor + 32);
    const attrs = u32(cursor + 38);
    const offset = u32(cursor + 42);

    assert.equal(flags & ~0x080e, 0, "unsupported ZIP flags");
    assert.ok(method === 0 || method === 8, "only stored/deflated allowed");
    assert.equal((attrs >>> 16) & 0xf000, 0x8000, "entries must be regular files");
    assert.equal(offset, expectedOffset, "local entries must be contiguous");

    const name = zip.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    assert.match(name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, `unsafe root entry name: ${name}`);
    assert.notEqual(name.toLowerCase(), "data");

    assert.equal(u32(offset), 0x04034b50);
    assert.equal(u16(offset + 6), flags);
    assert.equal(u16(offset + 8), method);
    assert.equal(u32(offset + 14), crc);
    assert.equal(u32(offset + 18), compressed);
    assert.equal(u32(offset + 22), size);
    const localExtra = u16(offset + 28);
    const dataStart = offset + 30 + nameLen + localExtra;
    const payload = zip.subarray(dataStart, dataStart + compressed);
    const expanded = method === 0 ? payload : inflateRawSync(payload, { maxOutputLength: Math.max(1, size) });
    assert.equal(expanded.length, size);
    assert.equal(crc32(expanded) >>> 0, crc);

    files.set(name, expanded);
    totalExpanded += size;
    expectedOffset = dataStart + compressed;
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  assert.equal(cursor, eocd);
  assert.equal(expectedOffset, cdStart);
  assert.ok(totalExpanded <= 48 * 1024 * 1024);

  const expectedFiles = [
    "LICENSE",
    "README.md",
    "THIRD-PARTY-LICENSES.txt",
    "backend.cjs",
    "main.js",
    "manifest.json",
    "styles.css",
  ];
  assert.deepEqual([...files.keys()].sort(), expectedFiles);
});

test("real LearnHarness v0.9.2 verifyCommunityPluginPackage & createPluginHost E2E against disposable /tmp", async (t) => {
  const lhRoot = path.resolve(process.env.LEARNHARNESS_DIR ?? path.join(ROOT, "..", "learnharness"));
  const pkgVerifierPath = path.join(lhRoot, "src", "server", "community-plugin-package.ts");
  const pluginHostPath = path.join(lhRoot, "src", "server", "plugin-host.ts");
  const zipPath = path.join(ROOT, "release", "learnharness-domain-pedagogy-0.2.0.zip");

  if (!fs.existsSync(pkgVerifierPath) || !fs.existsSync(pluginHostPath) || !fs.existsSync(zipPath)) {
    t.skip("Requires local LearnHarness checkout and packaged 0.2.0 release ZIP");
    return;
  }

  const { verifyCommunityPluginPackage } = (await import(
    pathToFileURL(pkgVerifierPath).href
  )) as {
    verifyCommunityPluginPackage: (
      zip: Buffer,
      options: {
        expectedId?: string;
        expectedVersion?: string;
        expectedApiVersion?: number;
        appVersion?: string;
      },
    ) => { manifest: { id: string; version: string; minAppVersion: string }; sha256: string; files: Map<string, Buffer> };
  };

  const { createPluginHost } = (await import(pathToFileURL(pluginHostPath).href)) as {
    createPluginHost: (deps: Record<string, unknown>) => {
      initialize(): Promise<void>;
      setCommunityEnabled(enabled: boolean): Promise<void>;
      setEnabled(id: string, enabled: boolean): Promise<void>;
      list(): Array<{ id: string; status: string; enabled: boolean; error?: string }>;
      call(id: string, operation: string, input?: unknown): Promise<unknown>;
      agentContributions(
        context: { chatId: string; agent: PluginAgentKind },
        reservedToolNames: readonly string[],
      ): { instructions: string[]; tools: unknown[] };
      dispose(): Promise<void>;
    };
  };

  // 1. Verify release ZIP with real LearnHarness v0.9.2 package verifier.
  const zipBytes = fs.readFileSync(zipPath);
  const verified = verifyCommunityPluginPackage(zipBytes, {
    expectedId: "learnharness-domain-pedagogy",
    expectedVersion: "0.2.0",
    expectedApiVersion: 1,
    appVersion: "0.9.2",
  });
  assert.equal(verified.manifest.id, "learnharness-domain-pedagogy");
  assert.equal(verified.manifest.version, "0.2.0");
  assert.equal(verified.manifest.minAppVersion, "0.9.2");

  // 2. Install extracted verified ZIP files into a disposable /tmp plugin host and test full E2E!
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-real-host-e2e-"));
  const pluginsDir = path.join(tempRoot, "plugins");
  const distTarget = path.join(pluginsDir, "learnharness-domain-pedagogy", "dist");
  fs.mkdirSync(distTarget, { recursive: true });
  for (const [name, bytes] of verified.files) {
    const out = path.join(distTarget, name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, bytes);
  }

  const eventListeners = new Set<(event: unknown) => void>();
  const fireHostEvent = (event: unknown) => {
    for (const listener of [...eventListeners]) listener(event);
  };

  const host = createPluginHost({
    directory: pluginsDir,
    appVersion: "0.9.2",
    subscribeEvents(listener: (event: unknown) => void) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    createServices() {
      return {
        learning: {
          directory: tempRoot,
          listSessions: () => [],
          getSession: () => null,
          graph: () => ({ nodes: [], edges: [], chains: [], clusters: [], positions: {}, sources: [] }),
          readGraphFile: () => {
            throw new Error("Unused in E2E");
          },
        },
        inference: {
          catalog: async () => ({ providers: [], defaults: {} }),
          stream: async function* () {},
          complete: async () => ({ role: "assistant", content: [] }),
        },
        agents: { dispose() {} },
        workers: { dispose() {} },
        createBackgroundTool() {
          throw new Error("Unused in E2E");
        },
      };
    },
  });

  const prevCwd = process.cwd();
  process.chdir(lhRoot);
  try {
    await host.initialize();
    await host.setCommunityEnabled(true);
    await host.setEnabled("learnharness-domain-pedagogy", true);

    const listed = host.list().find((item) => item.id === "learnharness-domain-pedagogy");
    assert.ok(listed);
    assert.equal(listed.enabled, true);
    assert.equal(listed.status, "active", `Plugin failed to activate: ${listed.error ?? ""}`);

    // Untouched startup emits ZERO instructions.
    assert.deepEqual(
      host.agentContributions({ chatId: "chat_plain", agent: "teacher" }, []).instructions,
      [],
    );

    // Configure Folder Context and bind session chat_frm through real host RPCs.
    await host.call("learnharness-domain-pedagogy", "upsert-folder", {
      folder: {
        folderId: "frm-2026",
        name: "Financial Risk Management",
        pedagogy: {
          primaryProfile: "model-conditional",
          secondaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Require basis-point calibration and explicit yield-curve assumptions.",
        attachedPaths: ["/courses/risk/syllabus.md"],
        syllabusChecklist: [
          {
            id: "dur",
            title: "Duration & Convexity",
            attachedPaths: ["/courses/risk/lectures/04-duration.pdf"],
            status: "active",
          },
          {
            id: "var",
            title: "VaR & Expected Shortfall",
            attachedPaths: [],
            status: "queued",
          },
        ],
      },
    });
    await host.call("learnharness-domain-pedagogy", "bind-session-folder", {
      sessionId: "chat_frm",
      folderId: "frm-2026",
    });

    fireHostEvent({ type: "turn-started", chatId: "chat_frm" });
    for (const agent of ["prober", "teacher", "practice"] as const) {
      const contribs = host.agentContributions({ chatId: "chat_frm", agent }, []);
      assert.equal(contribs.instructions.length, 1, `Expected 1 instruction block for ${agent}`);
      assert.match(contribs.instructions[0]!, /Financial Risk Management/);
      assert.match(contribs.instructions[0]!, /\/courses\/risk\/syllabus\.md/);
      assert.match(contribs.instructions[0]!, /\/courses\/risk\/lectures\/04-duration\.pdf/);
      assert.match(contribs.instructions[0]!, /Duration & Convexity/);
      assert.match(contribs.instructions[0]!, /`pdf`/);
    }

    // Switching turn-started back to unbound chat_plain clears registered instructions cleanly!
    fireHostEvent({ type: "turn-started", chatId: "chat_plain" });
    assert.deepEqual(
      host.agentContributions({ chatId: "chat_plain", agent: "teacher" }, []).instructions,
      [],
    );
  } finally {
    process.chdir(prevCwd);
    await host.dispose();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
