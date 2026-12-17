import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  DEFAULT_STORAGE_STATE,
  MAX_FOLDER_INSTRUCTIONS_LENGTH,
  MAX_FOLDER_PATHS,
  MAX_PATH_LENGTH,
  NewerSchemaVersionError,
  STORAGE_SCHEMA_VERSION,
  formatCompactPillLabel,
  formatFolderShortLabel,
  isLegacyDefaultConfig,
  isLegacyPassthrough,
  isValidFolderId,
  isValidSessionId,
  nextSyllabusStatus,
  normalizeAttachedPath,
  parseAttachedPaths,
  parseFolderContextConfig,
  parsePedagogyConfig,
  parseStoredState,
  parseSyllabusChecklist,
  resolveSessionConfig,
  resolveSessionContext,
  sanitizePedagogyConfig,
  slugifyEntityId,
  type FolderContextConfig,
  type StoredPedagogyState,
} from "../src/contract.ts";
import { STATE_FILENAME, readStoredState, writeStoredStateAtomic } from "../src/storage.ts";

function makeRiskFolder(): FolderContextConfig {
  return {
    folderId: "financial-risk",
    name: "Financial Risk Management",
    pedagogy: {
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L4",
      familiarityHint: "working",
    },
    instructions: "Use continuous compounding unless a problem specifies discrete annual rates.",
    attachedPaths: ["/courses/risk/syllabus.md", "/courses/risk/lectures"],
    syllabusChecklist: [
      {
        id: "mod-fixed-income",
        title: "Fixed Income Risk",
        attachedPaths: [],
        status: "active",
      },
      {
        id: "topic-duration",
        title: "Duration & Convexity",
        parentId: "mod-fixed-income",
        attachedPaths: ["/courses/risk/lectures/04-duration.pdf"],
        status: "active",
        notes: "Focus on callable bond negative convexity traps.",
      },
      {
        id: "topic-var",
        title: "Value at Risk & Expected Shortfall",
        attachedPaths: ["/courses/risk/lectures/07-var-es.pdf"],
        status: "queued",
      },
    ],
    updatedAt: "2026-01-15T10:00:00.000Z",
  };
}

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

test("parsePedagogyConfig, path normalization, syllabus validation, and folder validation enforce strict bounds", () => {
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

  assert.equal(isValidFolderId("financial-risk"), true);
  assert.equal(isValidFolderId("course.2026_1"), true);
  assert.equal(isValidFolderId("course."), false);
  assert.equal(isValidFolderId("__proto__"), false);
  assert.equal(isValidFolderId("aux"), false);
  assert.equal(isValidFolderId("../bad"), false);

  // Path normalization and rejection of NUL / control chars / blanks / overlong paths.
  assert.equal(normalizeAttachedPath("  /courses//risk/lectures/  "), "/courses/risk/lectures");
  assert.equal(normalizeAttachedPath("/"), "/");
  assert.equal(normalizeAttachedPath("C:\\courses\\risk\\"), "C:\\courses\\risk");
  assert.equal(normalizeAttachedPath("C:\\"), "C:\\");
  assert.throws(() => normalizeAttachedPath("/courses/risk\0/bad.md"), /NUL|control/i);
  assert.throws(() => normalizeAttachedPath("/courses/risk\n/bad.md"), /control/i);
  assert.throws(() => normalizeAttachedPath("/courses/risk\x1b/bad.md"), /control/i);
  assert.throws(() => normalizeAttachedPath("   "), /blank/i);
  assert.throws(() => normalizeAttachedPath("/" + "a".repeat(MAX_PATH_LENGTH)), /exceeds/i);

  // Deduplication and array cap.
  assert.deepEqual(
    parseAttachedPaths(["/courses/a.md", "/courses//a.md", "/courses/b.md"], MAX_FOLDER_PATHS),
    ["/courses/a.md", "/courses/b.md"],
  );
  const tooManyPaths = Array.from({ length: MAX_FOLDER_PATHS + 1 }, (_, i) => `/courses/f${i}.md`);
  assert.throws(() => parseAttachedPaths(tooManyPaths, MAX_FOLDER_PATHS), /exceeds maximum/i);

  // Syllabus checklist validation: cycles, dangling parents, duplicates rejected.
  assert.throws(
    () =>
      parseSyllabusChecklist([
        { id: "a", title: "A", parentId: "missing", attachedPaths: [], status: "queued" },
      ]),
    /unknown parentId/,
  );
  assert.throws(
    () =>
      parseSyllabusChecklist([
        { id: "a", title: "A", parentId: "a", attachedPaths: [], status: "queued" },
      ]),
    /own parent/,
  );
  assert.throws(
    () =>
      parseSyllabusChecklist([
        { id: "a", title: "A", parentId: "b", attachedPaths: [], status: "queued" },
        { id: "b", title: "B", parentId: "a", attachedPaths: [], status: "queued" },
      ]),
    /Cycle detected/,
  );
  assert.throws(
    () =>
      parseSyllabusChecklist([
        { id: "dup", title: "A", attachedPaths: [], status: "queued" },
        { id: "dup", title: "B", attachedPaths: [], status: "done" },
      ]),
    /Duplicate syllabus item id/,
  );

  // Folder instructions length and control char limits.
  assert.throws(
    () =>
      parseFolderContextConfig({
        ...makeRiskFolder(),
        instructions: "a".repeat(MAX_FOLDER_INSTRUCTIONS_LENGTH + 1),
      }),
    /exceeds/,
  );
  assert.throws(
    () =>
      parseFolderContextConfig({
        ...makeRiskFolder(),
        instructions: "Good line\0bad NUL",
      }),
    /NUL|control/i,
  );

  assert.equal(nextSyllabusStatus("queued"), "active");
  assert.equal(nextSyllabusStatus("active"), "done");
  assert.equal(nextSyllabusStatus("done"), "queued");
  assert.equal(slugifyEntityId("Financial Risk Management", ["financial-risk-management"]), "financial-risk-management-2");
});

test("schema v1 migrates losslessly to v2 and schemaVersion > 2 throws NewerSchemaVersionError", () => {
  const v1State = {
    version: 1,
    revision: 7,
    defaults: {
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L4",
      familiarityHint: "working",
    },
    sessions: {
      chat_legacy_1: {
        primaryProfile: "mechanistic",
        targetDepth: "L3",
        familiarityHint: "rusty",
      },
    },
  };

  const migrated = parseStoredState(v1State);
  assert.equal(migrated.version, STORAGE_SCHEMA_VERSION);
  assert.equal(migrated.revision, 7);
  assert.deepEqual(migrated.defaults, v1State.defaults);
  assert.deepEqual(migrated.sessions, v1State.sessions);
  assert.deepEqual(migrated.folders, {});
  assert.deepEqual(migrated.sessionFolders, {});

  // Schema version 3 (> 2) MUST throw NewerSchemaVersionError.
  assert.throws(
    () =>
      parseStoredState({
        version: 3,
        revision: 1,
        defaults: DEFAULT_PEDAGOGY_CONFIG,
        sessions: {},
        folders: {},
        sessionFolders: {},
      }),
    NewerSchemaVersionError,
  );

  // Dangling sessionFolders reference in v2 is rejected.
  assert.throws(
    () =>
      parseStoredState({
        version: 2,
        revision: 1,
        defaults: DEFAULT_PEDAGOGY_CONFIG,
        sessions: {},
        folders: {},
        sessionFolders: { chat_1: "nonexistent-folder" },
      }),
    /unknown folderId/,
  );
});

test("precedence resolves session override > bound folder pedagogy > workspace defaults and preserves legacy passthrough", () => {
  const folder = makeRiskFolder();
  const state: StoredPedagogyState = {
    version: STORAGE_SCHEMA_VERSION,
    revision: 3,
    defaults: {
      primaryProfile: "axiomatic",
      targetDepth: "L4",
      familiarityHint: "auto",
    },
    sessions: {
      chat_overridden: {
        primaryProfile: "mechanistic",
        targetDepth: "L5",
        familiarityHint: "exam-polish",
      },
    },
    folders: {
      [folder.folderId]: folder,
    },
    sessionFolders: {
      chat_folder_only: folder.folderId,
      chat_overridden: folder.folderId,
    },
  };

  // Unbound session with untouched defaults -> legacy passthrough.
  const unbound = resolveSessionContext(state, "chat_unbound");
  assert.equal(unbound.pedagogySource, "default");
  assert.equal(unbound.hasOverride, false);
  assert.equal(unbound.folder, null);
  assert.equal(unbound.bindingSource, "none");
  assert.equal(isLegacyPassthrough(unbound.config, unbound.folder), true);

  // Folder-bound session without session override -> inherits folder pedagogy.
  const folderBound = resolveSessionContext(state, "chat_folder_only");
  assert.equal(folderBound.pedagogySource, "folder");
  assert.equal(folderBound.hasOverride, false);
  assert.equal(folderBound.bindingSource, "explicit");
  assert.equal(folderBound.folder?.folderId, "financial-risk");
  assert.deepEqual(folderBound.config, folder.pedagogy);
  assert.equal(isLegacyPassthrough(folderBound.config, folderBound.folder), false);

  // Folder-bound session WITH explicit session override -> session override wins for pedagogy, folder stays bound.
  const overridden = resolveSessionContext(state, "chat_overridden");
  assert.equal(overridden.pedagogySource, "session");
  assert.equal(overridden.hasOverride, true);
  assert.equal(overridden.bindingSource, "explicit");
  assert.equal(overridden.folder?.folderId, "financial-risk");
  assert.equal(overridden.config.primaryProfile, "mechanistic");
  assert.equal(overridden.config.targetDepth, "L5");
  assert.deepEqual(overridden.basePedagogy, folder.pedagogy);

  // Host-discovered folderId binds automatically when no explicit binding exists.
  const hostBound = resolveSessionContext(state, "chat_host_auto", folder.folderId);
  assert.equal(hostBound.bindingSource, "host");
  assert.equal(hostBound.pedagogySource, "folder");
  assert.deepEqual(hostBound.config, folder.pedagogy);

  // Backwards-compatible resolveSessionConfig wrapper still works.
  const legacyWrapper = resolveSessionConfig(state, "chat_folder_only");
  assert.equal(legacyWrapper.hasOverride, false);
  assert.equal(legacyWrapper.config.primaryProfile, "model-conditional");
});

test("storage startup is nonwriting, migrates v1 on read without rewriting, refuses newer/corrupt schemas, and persists v2 atomically", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-storage-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    // Missing directory/file returns defaults without creating anything on disk.
    const initial = readStoredState(dataDir);
    assert.equal(initial.exists, false);
    assert.deepEqual(initial.state, DEFAULT_STORAGE_STATE);
    assert.equal(isLegacyDefaultConfig(initial.state.defaults), true);
    assert.equal(fs.existsSync(dataDir), false);

    // Existing v1 file on disk migrates cleanly on read without touching disk bytes.
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, STATE_FILENAME);
    const v1Disk =
      JSON.stringify(
        {
          version: 1,
          revision: 4,
          defaults: {
            primaryProfile: "applied-quant",
            targetDepth: "L3",
            familiarityHint: "working",
          },
          sessions: {
            chat_old: {
              primaryProfile: "model-conditional",
              targetDepth: "L4",
              familiarityHint: "auto",
            },
          },
        },
        null,
        2,
      ) + "\n";
    fs.writeFileSync(file, v1Disk, "utf8");
    const migratedRead = readStoredState(dataDir);
    assert.equal(migratedRead.exists, true);
    assert.equal(migratedRead.state.version, 2);
    assert.equal(migratedRead.state.revision, 4);
    assert.equal(migratedRead.state.sessions.chat_old?.primaryProfile, "model-conditional");
    assert.deepEqual(migratedRead.state.folders, {});
    assert.equal(fs.readFileSync(file, "utf8"), v1Disk, "Read must never rewrite v1 file eagerly");

    // Atomic v2 write persists folders & bindings cleanly with zero leftover tmp files.
    const folder = makeRiskFolder();
    const toSave: StoredPedagogyState = {
      version: STORAGE_SCHEMA_VERSION,
      revision: 5,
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
      folders: {
        [folder.folderId]: folder,
      },
      sessionFolders: {
        chat_bond_01: folder.folderId,
      },
    };
    const saved = writeStoredStateAtomic(dataDir, toSave);
    assert.deepEqual(saved, toSave);
    assert.deepEqual(fs.readdirSync(dataDir), [STATE_FILENAME]);

    const reloaded = readStoredState(dataDir);
    assert.equal(reloaded.exists, true);
    assert.deepEqual(reloaded.state, toSave);

    // Newer schema version (3) MUST throw and leave disk bytes untouched.
    const futurePayload = JSON.stringify({ version: 3, futureFeature: true }, null, 2) + "\n";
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

    // Target path is a directory -> rejected BEFORE creating any temp file (even in a read-only dir).
    fs.mkdirSync(file);
    const nonRoot = typeof process.getuid === "function" ? process.getuid() !== 0 : false;
    if (nonRoot) fs.chmodSync(dataDir, 0o500);
    try {
      assert.throws(() => writeStoredStateAtomic(dataDir, toSave), /not a regular file/);
    } finally {
      if (nonRoot) fs.chmodSync(dataDir, 0o700);
    }
    assert.deepEqual(fs.readdirSync(dataDir), [STATE_FILENAME]);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("formatCompactPillLabel renders concise badges for profiles, blends, inferred auto, and bound folders", () => {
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

  // Compact folder-prefixed label fits comfortably inside the 192px top-bar slot.
  assert.equal(formatFolderShortLabel("Financial Risk Management", 10), "Financial…");
  const folderPill = formatCompactPillLabel(
    {
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L4",
      familiarityHint: "working",
    },
    null,
    "Financial Risk Management",
  );
  assert.equal(folderPill, "Financial… · Econ+Q·L4");
  assert.ok(folderPill.length <= 26);
});
