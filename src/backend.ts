import type { PluginAgentKind, PluginBackendContext } from "learnharness-plugin-api";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  cloneConfig,
  cloneStoredState,
  configsEqual,
  isLegacyDefaultConfig,
  isValidSessionId,
  parsePedagogyConfig,
  resolveSessionConfig,
  type AssumptionsRegimeEntry,
  type InferredProfileRecommendation,
  type PedagogyPromptBundle,
  type PluginStateSnapshot,
  type SessionPedagogyConfig,
  type SessionPedagogySnapshot,
  type StoredPedagogyState,
} from "./contract.ts";
import { assemblePromptBundle } from "./prompts.ts";
import { readStoredState, writeStoredStateAtomic } from "./storage.ts";
import { extractAssumptionsRegimeBoxes, extractProbeRecommendation } from "./transcript.ts";

type BackendContext = Pick<
  PluginBackendContext,
  "dataDirectory" | "signal" | "handle" | "registerInstructions" | "events"
> & {
  learning?: Pick<PluginBackendContext["learning"], "getSession">;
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
    const { config } = resolveSessionConfig(state, targetId);
    const { inferredFromProbe } =
      config.primaryProfile === "auto" && targetId
        ? inspectSessionTranscript(targetId)
        : { inferredFromProbe: null };
    const bundle = assemblePromptBundle(config, { inferredFromProbe });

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
    return {
      version: copy.version,
      revision: copy.revision,
      defaults: copy.defaults,
      sessions: copy.sessions,
      activeSessionId,
    };
  }

  function sessionSnapshot(sessionId: string): SessionPedagogySnapshot {
    const { config, hasOverride } = resolveSessionConfig(state, sessionId);
    const { inferredFromProbe, assumptions } = inspectSessionTranscript(sessionId);
    const previews = assemblePromptBundle(config, { inferredFromProbe });
    return {
      sessionId,
      effective: config,
      hasOverride,
      defaults: cloneConfig(state.defaults),
      inferredFromProbe,
      isLegacyDefault: isLegacyDefaultConfig(config),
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

  // Synchronously resolve per-session instructions before agent construction on turn-started.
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

    ctx.handle("preview-instructions", (input) => {
      assertActive();
      const record = requireObject(input, "Expected { config } payload.");
      const config = parsePedagogyConfig(record.config);
      const includeLegacyDefault = record.includeLegacyDefault === true;
      return assemblePromptBundle(config, { includeLegacyDefault });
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
