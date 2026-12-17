import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  DEFAULT_STORAGE_STATE,
  NewerSchemaVersionError,
  STORAGE_SCHEMA_VERSION,
  formatCompactPillLabel,
  isLegacyDefaultConfig,
  isValidSessionId,
  parsePedagogyConfig,
  parseStoredState,
  resolveSessionConfig,
  sanitizePedagogyConfig,
  type StoredPedagogyState,
} from "../src/contract.ts";
import { STATE_FILENAME, readStoredState, writeStoredStateAtomic } from "../src/storage.ts";

test("sanitizePedagogyConfig handles missing, partial, invalid, and duplicate blend values safely", () => {
  assert.deepEqual(sanitizePedagogyConfig(undefined), DEFAULT_PEDAGOGY_CONFIG);
  assert.deepEqual(sanitizePedagogyConfig(null), DEFAULT_PEDAGOGY_CONFIG);
  assert.deepEqual(sanitizePedagogyConfig("broken"), DEFAULT_PEDAGOGY_CONFIG);
  assert.deepEqual(sanitizePedagogyConfig([]), DEFAULT_PEDAGOGY_CONFIG);

  assert.deepEqual(
    sanitizePedagogyConfig({
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L3",
      familiarityHint: "working",
    }),
    {
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L3",
      familiarityHint: "working",
    },
  );

  // Duplicate primary === secondary is stripped cleanly.
  assert.deepEqual(
    sanitizePedagogyConfig({
      primaryProfile: "mechanistic",
      secondaryProfile: "mechanistic",
      targetDepth: "L5",
      familiarityHint: "blank",
    }),
    {
      primaryProfile: "mechanistic",
      targetDepth: "L5",
      familiarityHint: "blank",
    },
  );

  // secondaryProfile: "auto" is invalid and stripped; bad enums fall back safely.
  assert.deepEqual(
    sanitizePedagogyConfig({
      primaryProfile: "auto",
      secondaryProfile: "auto",
      targetDepth: "L99",
      familiarityHint: "expert",
    }),
    {
      primaryProfile: "auto",
      targetDepth: "L4",
      familiarityHint: "auto",
    },
  );
});

test("parsePedagogyConfig and parseStoredState reject malformed inputs and prototype keys", () => {
  assert.throws(() => parsePedagogyConfig(null));
  assert.throws(() =>
    parsePedagogyConfig({
      primaryProfile: "axiomatic",
      targetDepth: "L4",
      familiarityHint: "auto",
      extraField: true,
    }),
  );
  assert.throws(() =>
    parsePedagogyConfig({
      primaryProfile: "model-conditional",
      secondaryProfile: "auto",
      targetDepth: "L4",
      familiarityHint: "auto",
    }),
  );
  assert.throws(() =>
    parsePedagogyConfig({
      primaryProfile: "axiomatic",
      targetDepth: "L1",
      familiarityHint: "auto",
    }),
  );

  // Valid secondary "none" normalizes to omitted.
  assert.deepEqual(
    parsePedagogyConfig({
      primaryProfile: "model-conditional",
      secondaryProfile: "none",
      targetDepth: "L4",
      familiarityHint: "exam-polish",
    }),
    {
      primaryProfile: "model-conditional",
      targetDepth: "L4",
      familiarityHint: "exam-polish",
    },
  );

  assert.equal(isValidSessionId("chat_123-abc"), true);
  assert.equal(isValidSessionId("CON"), false);
  assert.equal(isValidSessionId("__proto__"), false);
  assert.equal(isValidSessionId("../escape"), false);
  assert.equal(isValidSessionId(""), false);

  assert.throws(() =>
    parseStoredState({
      version: 2,
      revision: 1,
      defaults: DEFAULT_PEDAGOGY_CONFIG,
      sessions: {},
    }),
    NewerSchemaVersionError,
  );
});

test("storage startup is nonwriting, refuses newer/corrupt schemas without overwriting, and persists atomically", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-storage-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    // Missing directory/file returns defaults without creating anything on disk.
    const initial = readStoredState(dataDir);
    assert.equal(initial.exists, false);
    assert.deepEqual(initial.state, DEFAULT_STORAGE_STATE);
    assert.equal(isLegacyDefaultConfig(initial.state.defaults), true);
    assert.equal(fs.existsSync(dataDir), false);

    // Atomic write persists cleanly with zero leftover tmp files.
    const toSave: StoredPedagogyState = {
      version: STORAGE_SCHEMA_VERSION,
      revision: 1,
      defaults: {
        primaryProfile: "model-conditional",
        secondaryProfile: "applied-quant",
        targetDepth: "L4",
        familiarityHint: "working",
      },
      sessions: {
        chat_bond_01: {
          primaryProfile: "mechanistic",
          targetDepth: "L3",
          familiarityHint: "rusty",
        },
      },
    };
    const saved = writeStoredStateAtomic(dataDir, toSave);
    assert.deepEqual(saved, toSave);
    assert.deepEqual(fs.readdirSync(dataDir), [STATE_FILENAME]);

    const reloaded = readStoredState(dataDir);
    assert.equal(reloaded.exists, true);
    assert.deepEqual(reloaded.state, toSave);

    // Per-session override resolution falls back cleanly to defaults.
    const overridden = resolveSessionConfig(reloaded.state, "chat_bond_01");
    assert.equal(overridden.hasOverride, true);
    assert.equal(overridden.config.primaryProfile, "mechanistic");

    const defaulted = resolveSessionConfig(reloaded.state, "chat_unknown");
    assert.equal(defaulted.hasOverride, false);
    assert.equal(defaulted.config.primaryProfile, "model-conditional");
    assert.equal(defaulted.config.secondaryProfile, "applied-quant");

    // Newer schema version MUST throw and leave disk bytes untouched.
    const file = path.join(dataDir, STATE_FILENAME);
    const futurePayload = JSON.stringify({ version: 2, futureFeature: true }, null, 2) + "\n";
    fs.writeFileSync(file, futurePayload, "utf8");
    assert.throws(() => readStoredState(dataDir), NewerSchemaVersionError);
    assert.equal(fs.readFileSync(file, "utf8"), futurePayload);

    // Corrupt JSON MUST throw and leave disk bytes untouched.
    const broken = "{not-valid-json";
    fs.writeFileSync(file, broken, "utf8");
    assert.throws(() => readStoredState(dataDir), /Corrupt Domain Pedagogy state file/);
    assert.equal(fs.readFileSync(file, "utf8"), broken);

    // Symlink target refused without following it.
    fs.rmSync(file);
    const decoy = path.join(tempRoot, "decoy.json");
    fs.writeFileSync(decoy, JSON.stringify(toSave), "utf8");
    fs.symlinkSync(decoy, file);
    assert.throws(() => readStoredState(dataDir), /symlink/);
    assert.throws(() => writeStoredStateAtomic(dataDir, toSave), /symlink/);
    fs.rmSync(file);

    // Failed atomic rename (directory at target) leaves no tmp files behind.
    fs.mkdirSync(file);
    assert.throws(() => writeStoredStateAtomic(dataDir, toSave));
    assert.deepEqual(fs.readdirSync(dataDir), [STATE_FILENAME]);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("formatCompactPillLabel renders concise badges for profiles, blends, and inferred auto", () => {
  assert.equal(formatCompactPillLabel(DEFAULT_PEDAGOGY_CONFIG), "Axiomatic · L4");
  assert.equal(
    formatCompactPillLabel({
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L4",
      familiarityHint: "working",
    }),
    "Econ & Model+Quant · L4",
  );
  assert.equal(
    formatCompactPillLabel(
      {
        primaryProfile: "auto",
        targetDepth: "L3",
        familiarityHint: "auto",
      },
      { primaryProfile: "model-conditional", secondaryProfile: "applied-quant" },
    ),
    "Auto→Econ & Model+Quant · L3",
  );
});
