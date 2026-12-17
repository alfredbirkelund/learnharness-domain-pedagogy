import type { PluginAgentKind, PluginBackendContext } from "learnharness-plugin-api";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  MAX_FOLDERS,
  MAX_FOLDER_PATHS,
  MAX_SESSIONS,
  MAX_SYLLABUS_ITEMS,
  cloneConfig,
  cloneFolderContext,
  cloneStoredState,
  cloneSyllabusItem,
  configsEqual,
  isLegacyDefaultConfig,
  isLegacyPassthrough,
  isSyllabusItemStatus,
  isValidFolderId,
  isValidSessionId,
  isValidSyllabusItemId,
  nextSyllabusStatus,
  normalizeAttachedPath,
  parseFolderContextConfig,
  parsePedagogyConfig,
  parseSyllabusChecklist,
  parseSyllabusItem,
  resolveSessionContext,
  type AssumptionsRegimeEntry,
  type FolderContextConfig,
  type InferredProfileRecommendation,
  type PedagogyPromptBundle,
  type PluginStateSnapshot,
  type SessionPedagogyConfig,
  type SessionPedagogySnapshot,
  type StoredPedagogyState,
} from "./contract.ts";
import { detectHostFolderApi, discoverHostSessionFolderId } from "./host-folders.ts";
import { assemblePromptBundle } from "./prompts.ts";
import { readStoredState, writeStoredStateAtomic } from "./storage.ts";
import { extractAssumptionsRegimeBoxes, extractProbeRecommendation } from "./transcript.ts";

type BackendContext = Pick<
  PluginBackendContext,
  "dataDirectory" | "signal" | "handle" | "registerInstructions" | "events"
> & {
  learning?: Partial<PluginBackendContext["learning"]>;
};

function requireObject(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(message);
  }
  return input as Record<string, unknown>;
}

function requireSessionIdArg(input: unknown): string {
  const record = requireObject(input, "Expected an object containing sessionId.");
  if (!isValidSessionId(record.sessionId)) {
    throw new Error("Expected a valid sessionId.");
  }
  return record.sessionId;
}

function requireExistingFolderId(
  state: StoredPedagogyState,
  folderId: unknown,
): string {
  if (!isValidFolderId(folderId)) {
    throw new Error("Expected a valid folderId.");
  }
  if (!Object.hasOwn(state.folders, folderId)) {
    throw new Error(`Unknown folderId: ${folderId}`);
  }
  return folderId;
}

export function activate(ctx: BackendContext): () => void {
  let state: StoredPedagogyState = readStoredState(ctx.dataDirectory).state;
  let activeSessionId: string | null = null;
  let disposed = false;

  const instructionDisposers: (() => void)[] = [];
  let lastRegistered: { prober: string | null; teacher: string | null; practice: string | null } = {
    prober: null,
    teacher: null,
    practice: null,
  };

  function assertActive(): void {
    if (disposed || ctx.signal.aborted) {
      throw new Error("Domain Pedagogy plugin is disabled.");
    }
  }

  function nextRevision(): number {
    if (state.revision >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Domain Pedagogy state revision limit reached.");
    }
    return state.revision + 1;
  }

  function nowIso(): string {
    return new Date().toISOString();
  }

  function inspectSessionTranscript(sessionId: string | null): {
    inferredFromProbe: InferredProfileRecommendation | null;
    assumptions: AssumptionsRegimeEntry[];
  } {
    if (!sessionId || !isValidSessionId(sessionId) || !ctx.learning?.getSession) {
      return { inferredFromProbe: null, assumptions: [] };
    }
    try {
      const record = ctx.learning.getSession(sessionId);
      if (!record || !Array.isArray(record.messages)) {
        return { inferredFromProbe: null, assumptions: [] };
      }
      return {
        inferredFromProbe: extractProbeRecommendation(record.messages),
        assumptions: extractAssumptionsRegimeBoxes(record.messages),
      };
    } catch {
      return { inferredFromProbe: null, assumptions: [] };
    }
  }

  function resolveForSession(sessionId: string | null) {
    const hostFolderId = discoverHostSessionFolderId(ctx.learning, sessionId);
    return resolveSessionContext(state, sessionId, hostFolderId);
  }

  function clearInstructions(): void {
    instructionDisposers.splice(0).forEach((dispose) => {
      try {
        dispose();
      } catch {
        // Ignore stale unregister calls during teardown.
      }
    });
    lastRegistered = { prober: null, teacher: null, practice: null };
  }

  function syncInstructions(sessionId?: string | null): PedagogyPromptBundle {
    const targetId = sessionId !== undefined ? sessionId : activeSessionId;
    const resolved = resolveForSession(targetId);
    const { inferredFromProbe } =
      resolved.config.primaryProfile === "auto" && targetId
        ? inspectSessionTranscript(targetId)
        : { inferredFromProbe: null };
    const bundle = assemblePromptBundle(resolved.config, {
      inferredFromProbe,
      folderContext: resolved.folder,
    });

    if (disposed || ctx.signal.aborted) {
      return bundle;
    }

    if (
      lastRegistered.prober === bundle.prober &&
      lastRegistered.teacher === bundle.teacher &&
      lastRegistered.practice === bundle.practice
    ) {
      return bundle;
    }

    clearInstructions();

    const entries: readonly (readonly [PluginAgentKind, string | null])[] = [
      ["prober", bundle.prober],
      ["teacher", bundle.teacher],
      ["practice", bundle.practice],
    ];
    for (const [agent, text] of entries) {
      if (text && text.trim().length > 0) {
        instructionDisposers.push(ctx.registerInstructions({ agents: [agent], text }));
      }
    }
    lastRegistered = {
      prober: bundle.prober,
      teacher: bundle.teacher,
      practice: bundle.practice,
    };
    return bundle;
  }

  function stateSnapshot(): PluginStateSnapshot {
    const copy = cloneStoredState(state);
    const hostInfo = detectHostFolderApi(ctx.learning);
    return {
      version: copy.version,
      revision: copy.revision,
      defaults: copy.defaults,
      sessions: copy.sessions,
      folders: copy.folders,
      sessionFolders: copy.sessionFolders,
      hostFolders: hostInfo.folders,
      hostFolderApiSupported: hostInfo.supported,
      activeSessionId,
    };
  }

  function sessionSnapshot(sessionId: string): SessionPedagogySnapshot {
    const hostFolderId = discoverHostSessionFolderId(ctx.learning, sessionId);
    const resolved = resolveSessionContext(state, sessionId, hostFolderId);
    const { inferredFromProbe, assumptions } = inspectSessionTranscript(sessionId);
    const previews = assemblePromptBundle(resolved.config, {
      inferredFromProbe,
      folderContext: resolved.folder,
    });
    return {
      sessionId,
      effective: resolved.config,
      pedagogySource: resolved.pedagogySource,
      hasOverride: resolved.hasOverride,
      basePedagogy: resolved.basePedagogy,
      defaults: cloneConfig(state.defaults),
      folder: resolved.folder,
      folderId: resolved.folderId,
      hostFolderId,
      bindingSource: resolved.bindingSource,
      inferredFromProbe,
      isLegacyDefault: isLegacyDefaultConfig(resolved.config),
      isLegacyPassthrough: isLegacyPassthrough(resolved.config, resolved.folder),
      previews,
      assumptions,
      revision: state.revision,
    };
  }

  function commit(nextState: StoredPedagogyState): void {
    const saved = writeStoredStateAtomic(ctx.dataDirectory, nextState);
    state = saved;
    syncInstructions();
    ctx.events.emit("state-changed", stateSnapshot());
  }

  // Register workspace defaults immediately (no-op if untouched legacy default).
  syncInstructions(null);

  // Synchronously resolve per-session & per-folder instructions before agent construction on turn-started.
  const unsubscribeEvents =
    typeof ctx.events.on === "function"
      ? ctx.events.on((event) => {
          if (disposed || ctx.signal.aborted || !event || typeof event !== "object") return;
          if (event.type === "turn-started" && isValidSessionId(event.chatId)) {
            activeSessionId = event.chatId;
            syncInstructions(event.chatId);
          } else if (
            (event.type === "turn-settled" || event.type === "record-changed") &&
            isValidSessionId(event.chatId)
          ) {
            if (activeSessionId === event.chatId) {
              syncInstructions(event.chatId);
            }
          }
        })
      : () => {};

  const unregisters: (() => void)[] = [
    ctx.handle("get-state", () => {
      assertActive();
      return stateSnapshot();
    }),

    ctx.handle("get-session-state", (input) => {
      assertActive();
      const sessionId = requireSessionIdArg(input);
      activeSessionId = sessionId;
      syncInstructions(sessionId);
      return sessionSnapshot(sessionId);
    }),

    ctx.handle("set-defaults", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { config } payload.");
      const nextDefaults = parsePedagogyConfig(record.config);
      if (configsEqual(state.defaults, nextDefaults)) {
        return stateSnapshot();
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.defaults = nextDefaults;
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("reset-defaults", () => {
      assertActive();
      if (configsEqual(state.defaults, DEFAULT_PEDAGOGY_CONFIG)) {
        return stateSnapshot();
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.defaults = cloneConfig(DEFAULT_PEDAGOGY_CONFIG);
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("set-session-config", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { sessionId, config } payload.");
      if (!isValidSessionId(record.sessionId)) {
        throw new Error("Expected a valid sessionId.");
      }
      const nextConfig: SessionPedagogyConfig = parsePedagogyConfig(record.config);
      const sessionId = record.sessionId;
      activeSessionId = sessionId;
      const existing = Object.hasOwn(state.sessions, sessionId)
        ? state.sessions[sessionId]
        : undefined;
      if (existing && configsEqual(existing, nextConfig)) {
        syncInstructions(sessionId);
        return sessionSnapshot(sessionId);
      }
      if (!existing && Object.keys(state.sessions).length >= MAX_SESSIONS) {
        throw new Error(`Session overrides limit (${MAX_SESSIONS}) reached.`);
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.sessions[sessionId] = nextConfig;
      commit(nextState);
      return sessionSnapshot(sessionId);
    }),

    ctx.handle("clear-session-config", (input) => {
      assertActive();
      const sessionId = requireSessionIdArg(input);
      activeSessionId = sessionId;
      if (!Object.hasOwn(state.sessions, sessionId)) {
        syncInstructions(sessionId);
        return sessionSnapshot(sessionId);
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      delete nextState.sessions[sessionId];
      commit(nextState);
      return sessionSnapshot(sessionId);
    }),

    ctx.handle("upsert-folder", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folder } payload.");
      const rawFolder = requireObject(record.folder, "Folder context configuration must be an object.");
      const hasExplicitSyllabus = rawFolder.syllabusChecklist !== undefined;
      const parsed = parseFolderContextConfig(rawFolder, { defaultUpdatedAt: nowIso() });
      const existing = Object.hasOwn(state.folders, parsed.folderId)
        ? state.folders[parsed.folderId]
        : undefined;
      if (!existing && Object.keys(state.folders).length >= MAX_FOLDERS) {
        throw new Error(`Maximum of ${MAX_FOLDERS} folder contexts reached.`);
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.folders[parsed.folderId] = {
        ...parsed,
        syllabusChecklist:
          !hasExplicitSyllabus && existing
            ? existing.syllabusChecklist.map(cloneSyllabusItem)
            : parsed.syllabusChecklist,
        updatedAt: nowIso(),
      };
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("delete-folder", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      delete nextState.folders[folderId];
      for (const [sid, boundId] of Object.entries(nextState.sessionFolders)) {
        if (boundId === folderId) {
          delete nextState.sessionFolders[sid];
        }
      }
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("bind-session-folder", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { sessionId, folderId } payload.");
      if (!isValidSessionId(record.sessionId)) {
        throw new Error("Expected a valid sessionId.");
      }
      const sessionId = record.sessionId;
      activeSessionId = sessionId;
      const rawFolderId = record.folderId;

      if (rawFolderId === null || rawFolderId === undefined || rawFolderId === "") {
        if (!Object.hasOwn(state.sessionFolders, sessionId)) {
          syncInstructions(sessionId);
          return sessionSnapshot(sessionId);
        }
        const nextState = cloneStoredState(state);
        nextState.revision = nextRevision();
        delete nextState.sessionFolders[sessionId];
        commit(nextState);
        return sessionSnapshot(sessionId);
      }

      const folderId = requireExistingFolderId(state, rawFolderId);
      if (state.sessionFolders[sessionId] === folderId) {
        syncInstructions(sessionId);
        return sessionSnapshot(sessionId);
      }
      if (!Object.hasOwn(state.sessionFolders, sessionId) && Object.keys(state.sessionFolders).length >= MAX_SESSIONS) {
        throw new Error(`Session folder bindings limit (${MAX_SESSIONS}) reached.`);
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.sessionFolders[sessionId] = folderId;
      commit(nextState);
      return sessionSnapshot(sessionId);
    }),

    ctx.handle("add-folder-path", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId, path } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      const cleanPath = normalizeAttachedPath(record.path);
      const existing = state.folders[folderId]!;
      if (existing.attachedPaths.includes(cleanPath)) {
        return stateSnapshot();
      }
      if (existing.attachedPaths.length >= MAX_FOLDER_PATHS) {
        throw new Error(`Folder attachedPaths exceeds maximum of ${MAX_FOLDER_PATHS} entries.`);
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.folders[folderId]!.attachedPaths.push(cleanPath);
      nextState.folders[folderId]!.updatedAt = nowIso();
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("remove-folder-path", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId, path } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      const cleanPath = normalizeAttachedPath(record.path);
      const existing = state.folders[folderId]!;
      if (!existing.attachedPaths.includes(cleanPath)) {
        return stateSnapshot();
      }
      const nextState = cloneStoredState(state);
      nextState.revision = nextRevision();
      nextState.folders[folderId]!.attachedPaths = existing.attachedPaths.filter((p) => p !== cleanPath);
      nextState.folders[folderId]!.updatedAt = nowIso();
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("upsert-syllabus-item", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId, item } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      const item = parseSyllabusItem(record.item);
      const nextState = cloneStoredState(state);
      const folder = nextState.folders[folderId]!;
      const idx = folder.syllabusChecklist.findIndex((existing) => existing.id === item.id);
      if (idx >= 0) {
        folder.syllabusChecklist[idx] = item;
      } else {
        if (folder.syllabusChecklist.length >= MAX_SYLLABUS_ITEMS) {
          throw new Error(`syllabusChecklist exceeds maximum of ${MAX_SYLLABUS_ITEMS} items.`);
        }
        folder.syllabusChecklist.push(item);
      }
      // Validate complete checklist (parent existence & acyclicity).
      folder.syllabusChecklist = parseSyllabusChecklist(folder.syllabusChecklist);
      folder.updatedAt = nowIso();
      nextState.revision = nextRevision();
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("cycle-syllabus-item-status", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId, itemId } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      if (!isValidSyllabusItemId(record.itemId)) {
        throw new Error("Expected a valid itemId.");
      }
      const existingFolder = state.folders[folderId]!;
      const existingTarget = existingFolder.syllabusChecklist.find((item) => item.id === record.itemId);
      if (!existingTarget) {
        throw new Error(`Unknown syllabus itemId: ${record.itemId}`);
      }
      let nextStatus = nextSyllabusStatus(existingTarget.status);
      if (record.status !== undefined) {
        if (!isSyllabusItemStatus(record.status)) {
          throw new Error(`Invalid syllabus status: ${String(record.status)}`);
        }
        if (record.status === existingTarget.status) {
          return stateSnapshot();
        }
        nextStatus = record.status;
      }
      const nextState = cloneStoredState(state);
      const folder = nextState.folders[folderId]!;
      const target = folder.syllabusChecklist.find((item) => item.id === record.itemId)!;
      target.status = nextStatus;
      folder.updatedAt = nowIso();
      nextState.revision = nextRevision();
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("remove-syllabus-item", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { folderId, itemId } payload.");
      const folderId = requireExistingFolderId(state, record.folderId);
      if (!isValidSyllabusItemId(record.itemId)) {
        throw new Error("Expected a valid itemId.");
      }
      const nextState = cloneStoredState(state);
      const folder = nextState.folders[folderId]!;
      const target = folder.syllabusChecklist.find((item) => item.id === record.itemId);
      if (!target) {
        throw new Error(`Unknown syllabus itemId: ${record.itemId}`);
      }
      // Reparent direct children to target.parentId so removing a parent does not leave dangling references.
      const remaining = folder.syllabusChecklist
        .filter((item) => item.id !== record.itemId)
        .map((item) => {
          if (item.parentId !== record.itemId) return item;
          const updated = { ...item };
          if (target.parentId !== undefined) {
            updated.parentId = target.parentId;
          } else {
            delete updated.parentId;
          }
          return updated;
        });
      folder.syllabusChecklist = parseSyllabusChecklist(remaining);
      folder.updatedAt = nowIso();
      nextState.revision = nextRevision();
      commit(nextState);
      return stateSnapshot();
    }),

    ctx.handle("preview-instructions", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { config } payload.");
      const config = parsePedagogyConfig(record.config);
      const includeLegacyDefault = record.includeLegacyDefault === true;
      let folderContext: FolderContextConfig | null = null;
      if (record.folder !== undefined && record.folder !== null) {
        folderContext = parseFolderContextConfig(record.folder, { defaultUpdatedAt: nowIso() });
      } else if (typeof record.folderId === "string" && record.folderId.length > 0) {
        const fid = requireExistingFolderId(state, record.folderId);
        folderContext = cloneFolderContext(state.folders[fid]!);
      }
      return assemblePromptBundle(config, { includeLegacyDefault, folderContext });
    }),
  ];

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubscribeEvents();
    unregisters.splice(0).forEach((fn) => fn());
    clearInstructions();
  };

  return dispose;
}
