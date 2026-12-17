import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
}

function createMockBackendHost(dataDirectory: string, sessions: Record<string, MockSessionRecord> = {}) {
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

    // Synchronously switching turns between sessions updates registered instructions per chatId!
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
    dispose(); // idempotent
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

test("backend refuses activation when saved state has a newer schema version", () => {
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

  // Validate dist/manifest.json against exact v0.9.2 manifest constraints.
  const manifestPath = path.join(distDir, "manifest.json");
  const rawManifest = fs.readFileSync(manifestPath);
  assert.ok(rawManifest.length <= 32 * 1024, "manifest.json must be <= 32 KiB");
  const manifest = JSON.parse(rawManifest.toString("utf8")) as Record<string, unknown>;
  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "learnharness-domain-pedagogy");
  assert.match(String(manifest.id), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.match(String(manifest.version), /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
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

  // Load the actual compiled dist/backend.cjs bundle in Node via CJS require!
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

    const snap = host.call<SessionPedagogySnapshot>("set-session-config", {
      sessionId: "dist_smoke_econ",
      config: {
        primaryProfile: "model-conditional",
        secondaryProfile: "applied-quant",
        targetDepth: "L4",
        familiarityHint: "exam-polish",
      },
    });
    assert.equal(snap.hasOverride, true);
    assert.equal(host.instructionsFor("prober").length, 1);
    assert.equal(host.instructionsFor("teacher").length, 1);
    assert.equal(host.instructionsFor("practice").length, 1);
    assert.match(host.instructionsFor("teacher")[0]!, /Assumptions & Regime Box/);
    assert.match(host.instructionsFor("teacher")[0]!, /Devil's-Advocate Oral-Defense/i);

    (cleanup as () => void)();
    assert.equal(host.instructions.size, 0);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("release ZIP conforms to LearnHarness v0.9.2 strict Community Catalog archive rules", (t) => {
  const zipPath = path.join(ROOT, "release", "learnharness-domain-pedagogy-0.1.0.zip");
  if (!fs.existsSync(zipPath)) {
    t.skip("release ZIP not packaged yet; run npm run package first");
    return;
  }

  const zip = fs.readFileSync(zipPath);
  assert.ok(zip.length >= 22 && zip.length <= 16 * 1024 * 1024);

  const u16 = (at: number) => zip.readUInt16LE(at);
  const u32 = (at: number) => zip.readUInt32LE(at);

  // Locate EOCD (non-ZIP64, single-volume).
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
