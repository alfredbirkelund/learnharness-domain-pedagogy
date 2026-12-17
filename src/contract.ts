export const DOMAIN_PROFILES = [
  "auto",
  "axiomatic",
  "model-conditional",
  "mechanistic",
  "applied-quant",
] as const;

export type DomainPedagogyProfile = (typeof DOMAIN_PROFILES)[number];

export const CONCRETE_PROFILES = [
  "axiomatic",
  "model-conditional",
  "mechanistic",
  "applied-quant",
] as const;

export type ConcreteDomainProfile = Exclude<DomainPedagogyProfile, "auto">;

export const TARGET_DEPTHS = ["L2", "L3", "L4", "L5"] as const;
export type TargetDepth = (typeof TARGET_DEPTHS)[number];

export const FAMILIARITY_HINTS = [
  "auto",
  "blank",
  "rusty",
  "working",
  "exam-polish",
] as const;
export type FamiliarityHint = (typeof FAMILIARITY_HINTS)[number];

export interface SessionPedagogyConfig {
  primaryProfile: DomainPedagogyProfile;
  secondaryProfile?: Exclude<DomainPedagogyProfile, "auto">;
  targetDepth: TargetDepth;
  familiarityHint: FamiliarityHint;
}

export const STORAGE_SCHEMA_VERSION = 1 as const;

export interface StoredPedagogyState {
  version: typeof STORAGE_SCHEMA_VERSION;
  revision: number;
  defaults: SessionPedagogyConfig;
  sessions: Record<string, SessionPedagogyConfig>;
}

export interface InferredProfileRecommendation {
  primaryProfile: ConcreteDomainProfile;
  secondaryProfile?: ConcreteDomainProfile;
  rationale?: string;
}

export interface AssumptionsRegimeEntry {
  title: string;
  markdown: string;
  messageId?: string;
}

export interface PedagogyPromptBundle {
  isLegacyDefault: boolean;
  prober: string | null;
  teacher: string | null;
  practice: string | null;
}

export interface PluginStateSnapshot {
  version: typeof STORAGE_SCHEMA_VERSION;
  revision: number;
  defaults: SessionPedagogyConfig;
  sessions: Record<string, SessionPedagogyConfig>;
  activeSessionId: string | null;
}

export interface SessionPedagogySnapshot {
  sessionId: string;
  effective: SessionPedagogyConfig;
  hasOverride: boolean;
  defaults: SessionPedagogyConfig;
  inferredFromProbe: InferredProfileRecommendation | null;
  isLegacyDefault: boolean;
  previews: PedagogyPromptBundle;
  assumptions: AssumptionsRegimeEntry[];
  revision: number;
}

export const DEFAULT_PEDAGOGY_CONFIG: Readonly<SessionPedagogyConfig> = Object.freeze({
  primaryProfile: "axiomatic",
  targetDepth: "L4",
  familiarityHint: "auto",
});

export const DEFAULT_STORAGE_STATE: Readonly<StoredPedagogyState> = Object.freeze({
  version: STORAGE_SCHEMA_VERSION,
  revision: 0,
  defaults: DEFAULT_PEDAGOGY_CONFIG,
  sessions: Object.freeze({}),
});

export interface ProfileMetadata {
  id: DomainPedagogyProfile;
  label: string;
  shortLabel: string;
  disciplines: string;
  badgeColor: string;
  summary: string;
  checklist: readonly string[];
}

export const PROFILE_META: Readonly<Record<DomainPedagogyProfile, ProfileMetadata>> = Object.freeze({
  auto: {
    id: "auto",
    label: "Auto (Infer from Material)",
    shortLabel: "Auto",
    disciplines: "Detected during probe from goal and attached sources",
    badgeColor: "#5294d6",
    summary:
      "Infers the best-fitting epistemology during probing and emits a handoff recommendation in probe_done.",
    checklist: [
      "Prober maps topic and attached sources to Axiomatic, Model-Conditional, Mechanistic, or Applied Quant.",
      "Emits a structured Domain Pedagogy Recommendation in probe_done.",
      "Teacher and Practice adopt the inferred epistemology automatically.",
    ],
  },
  axiomatic: {
    id: "axiomatic",
    label: "Axiomatic / Deductive",
    shortLabel: "Axiomatic",
    disciplines: "Math, CS Theory, Formal Logic",
    badgeColor: "#5294d6",
    summary:
      "Unconditional truths first, motivated deductive chains, theorem necessity, and counterexample checks.",
    checklist: [
      "Establish caveat-free foundations before building derivations.",
      "Motivate every intermediate step as discoverable rather than decreed.",
      "Probe boundary cases, hypothesis necessity, and counterexamples.",
    ],
  },
  "model-conditional": {
    id: "model-conditional",
    label: "Model-Conditional / Equilibrium",
    shortLabel: "Econ & Model",
    disciplines: "Economics, Finance, Risk, Strategy, Business",
    badgeColor: "#d98a2b",
    summary:
      "Explicit Assumptions & Regime Boxes, 1st/2nd-order comparative statics, assumption-breaking traps, numerical calibration, and devil's-advocate defense.",
    checklist: [
      "Assumptions & Regime Box stated before deriving any model-dependent result.",
      "Comparative statics tracing 1st-order direction and 2nd-order curvature/feedback.",
      "Assumption-breaking traps (duration/callable, CAPM, Black-Scholes, MM).",
      "Order-of-magnitude numerical calibration (sign, units, basis-point scale).",
      "Devil's-advocate oral-defense questioning under skeptical challenge.",
    ],
  },
  mechanistic: {
    id: "mechanistic",
    label: "Mechanistic / Empirical",
    shortLabel: "Bio & Mech",
    disciplines: "Biology, Chemistry, Medicine, Empirical Sciences",
    badgeColor: "#2ea897",
    summary:
      "Structure-to-function causal pathways, perturbation predictions, and experimental-evidence discrimination.",
    checklist: [
      "Ground explanations in physical structure, causal pathways, and feedback loops.",
      "Specify experimental or physiological regime conditions (steady-state vs. transient).",
      "Check via perturbation predictions (upstream buildup, downstream starvation, compensation).",
      "Discriminate competing mechanisms by experimental or assay signatures.",
    ],
  },
  "applied-quant": {
    id: "applied-quant",
    label: "Applied Quant / Engineering",
    shortLabel: "Applied Quant",
    disciplines: "Engineering, Econometrics, ML, Coding",
    badgeColor: "#8b7ae8",
    summary:
      "Dimensional consistency, limiting cases, real-tool verification, and numerical/empirical failure modes.",
    checklist: [
      "Verify dimensional analysis and unit consistency at every modeling step.",
      "Test limiting cases (x -> 0, x -> infinity, zero-noise and saturation limits).",
      "Cross-check calculations or diagnostics in real tools (Excel, RStudio, Python, IDE).",
      "Interrogate numerical stability, bias-variance, and real-world failure modes.",
    ],
  },
});

export interface DepthMetadata {
  id: TargetDepth;
  label: string;
  shortLabel: string;
  description: string;
}

export const DEPTH_META: Readonly<Record<TargetDepth, DepthMetadata>> = Object.freeze({
  L2: {
    id: "L2",
    label: "L2 · Conceptual / Intuitive",
    shortLabel: "L2",
    description: "Mechanisms, directional tradeoffs, regime recognition, and spotting flawed claims; skip heavy formal proofs.",
  },
  L3: {
    id: "L3",
    label: "L3 · Applied / Problem-Solving",
    shortLabel: "L3",
    description: "Set up models cleanly, compute accurately, check magnitudes, and interpret results in context.",
  },
  L4: {
    id: "L4",
    label: "L4 · Independent Mastery",
    shortLabel: "L4",
    description: "Exam-ready mastery: novel setups, assumption traps, confusable discrimination, and independent defense (default).",
  },
  L5: {
    id: "L5",
    label: "L5 · Formal / Proof / Teach-It",
    shortLabel: "L5",
    description: "Rigorous derivations, edge-case proofs, counterexamples, generalizations, and adversarial oral defense.",
  },
});

export interface FamiliarityMetadata {
  id: FamiliarityHint;
  label: string;
  shortLabel: string;
  description: string;
}

export const FAMILIARITY_META: Readonly<Record<FamiliarityHint, FamiliarityMetadata>> = Object.freeze({
  auto: {
    id: "auto",
    label: "Auto (Standard Bracket)",
    shortLabel: "Auto",
    description: "Standard binary-search probing from the goal and initial evidence.",
  },
  blank: {
    id: "blank",
    label: "Blank (Foundations First)",
    shortLabel: "Blank",
    description: "Start below the course-material floor with everyday intuition and prerequisite bridges.",
  },
  rusty: {
    id: "rusty",
    label: "Rusty (Quick Refresh)",
    shortLabel: "Rusty",
    description: "Distinguish faded terminology from intact conceptual anchors before drilling gaps.",
  },
  working: {
    id: "working",
    label: "Working (Top-Down Deduction)",
    shortLabel: "Working",
    description: "Test mid/upper dependency branches first; passing infers lower prereqs to save time.",
  },
  "exam-polish": {
    id: "exam-polish",
    label: "Exam Polish (Ceiling & Traps)",
    shortLabel: "Exam Polish",
    description: "Start near the syllabus ceiling on edge cases, assumption traps, and discrimination.",
  },
});

const PROFILE_SET = new Set<string>(DOMAIN_PROFILES);
const CONCRETE_PROFILE_SET = new Set<string>(CONCRETE_PROFILES);
const DEPTH_SET = new Set<string>(TARGET_DEPTHS);
const FAMILIARITY_SET = new Set<string>(FAMILIARITY_HINTS);
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,250}$/;
const RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isDomainProfile(value: unknown): value is DomainPedagogyProfile {
  return typeof value === "string" && PROFILE_SET.has(value);
}

export function isConcreteDomainProfile(value: unknown): value is ConcreteDomainProfile {
  return typeof value === "string" && CONCRETE_PROFILE_SET.has(value);
}

export function isTargetDepth(value: unknown): value is TargetDepth {
  return typeof value === "string" && DEPTH_SET.has(value);
}

export function isFamiliarityHint(value: unknown): value is FamiliarityHint {
  return typeof value === "string" && FAMILIARITY_SET.has(value);
}

export function isValidSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SESSION_ID_RE.test(value) &&
    !RESERVED_NAME_RE.test(value) &&
    !FORBIDDEN_KEYS.has(value)
  );
}

export function isLegacyDefaultConfig(config: SessionPedagogyConfig): boolean {
  return (
    config.primaryProfile === DEFAULT_PEDAGOGY_CONFIG.primaryProfile &&
    config.secondaryProfile === undefined &&
    config.targetDepth === DEFAULT_PEDAGOGY_CONFIG.targetDepth &&
    config.familiarityHint === DEFAULT_PEDAGOGY_CONFIG.familiarityHint
  );
}

export function configsEqual(a: SessionPedagogyConfig, b: SessionPedagogyConfig): boolean {
  return (
    a.primaryProfile === b.primaryProfile &&
    a.secondaryProfile === b.secondaryProfile &&
    a.targetDepth === b.targetDepth &&
    a.familiarityHint === b.familiarityHint
  );
}

export function cloneConfig(config: SessionPedagogyConfig): SessionPedagogyConfig {
  return config.secondaryProfile !== undefined
    ? {
        primaryProfile: config.primaryProfile,
        secondaryProfile: config.secondaryProfile,
        targetDepth: config.targetDepth,
        familiarityHint: config.familiarityHint,
      }
    : {
        primaryProfile: config.primaryProfile,
        targetDepth: config.targetDepth,
        familiarityHint: config.familiarityHint,
      };
}

/** Resilient sanitizer for partial or legacy inputs; always returns a valid config. */
export function sanitizePedagogyConfig(value: unknown): SessionPedagogyConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return cloneConfig(DEFAULT_PEDAGOGY_CONFIG);
  }
  const record = value as Record<string, unknown>;
  const primaryProfile: DomainPedagogyProfile = isDomainProfile(record.primaryProfile)
    ? record.primaryProfile
    : DEFAULT_PEDAGOGY_CONFIG.primaryProfile;
  const rawSecondary = record.secondaryProfile;
  const secondaryProfile: ConcreteDomainProfile | undefined =
    isConcreteDomainProfile(rawSecondary) && rawSecondary !== primaryProfile
      ? rawSecondary
      : undefined;
  const targetDepth: TargetDepth = isTargetDepth(record.targetDepth)
    ? record.targetDepth
    : DEFAULT_PEDAGOGY_CONFIG.targetDepth;
  const familiarityHint: FamiliarityHint = isFamiliarityHint(record.familiarityHint)
    ? record.familiarityHint
    : DEFAULT_PEDAGOGY_CONFIG.familiarityHint;
  return secondaryProfile !== undefined
    ? { primaryProfile, secondaryProfile, targetDepth, familiarityHint }
    : { primaryProfile, targetDepth, familiarityHint };
}

/** Strict validator for RPC inputs and persisted records. Rejects unknown keys or invalid enums. */
export function parsePedagogyConfig(value: unknown): SessionPedagogyConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Pedagogy configuration must be an object.");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "primaryProfile",
    "secondaryProfile",
    "targetDepth",
    "familiarityHint",
  ]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown pedagogy configuration field: ${key}`);
    }
  }
  if (!isDomainProfile(record.primaryProfile)) {
    throw new Error(`Invalid primaryProfile: ${String(record.primaryProfile)}`);
  }
  if (!isTargetDepth(record.targetDepth)) {
    throw new Error(`Invalid targetDepth: ${String(record.targetDepth)}`);
  }
  if (!isFamiliarityHint(record.familiarityHint)) {
    throw new Error(`Invalid familiarityHint: ${String(record.familiarityHint)}`);
  }
  let secondaryProfile: ConcreteDomainProfile | undefined;
  if (
    record.secondaryProfile !== undefined &&
    record.secondaryProfile !== null &&
    record.secondaryProfile !== "" &&
    record.secondaryProfile !== "none"
  ) {
    if (!isConcreteDomainProfile(record.secondaryProfile)) {
      throw new Error(`Invalid secondaryProfile: ${String(record.secondaryProfile)}`);
    }
    if (record.secondaryProfile !== record.primaryProfile) {
      secondaryProfile = record.secondaryProfile;
    }
  }
  return secondaryProfile !== undefined
    ? {
        primaryProfile: record.primaryProfile,
        secondaryProfile,
        targetDepth: record.targetDepth,
        familiarityHint: record.familiarityHint,
      }
    : {
        primaryProfile: record.primaryProfile,
        targetDepth: record.targetDepth,
        familiarityHint: record.familiarityHint,
      };
}

export class NewerSchemaVersionError extends Error {
  readonly foundVersion: number;
  constructor(foundVersion: number) {
    super(
      `Unsupported Domain Pedagogy storage schema version (${foundVersion} > ${STORAGE_SCHEMA_VERSION}); refusing to overwrite newer format.`,
    );
    this.name = "NewerSchemaVersionError";
    this.foundVersion = foundVersion;
  }
}

export function parseStoredState(value: unknown): StoredPedagogyState {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid Domain Pedagogy state file: expected a JSON object.");
  }
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "number" || !Number.isSafeInteger(record.version) || record.version < 1) {
    throw new Error("Invalid Domain Pedagogy state file: missing or invalid schema version.");
  }
  if (record.version > STORAGE_SCHEMA_VERSION) {
    throw new NewerSchemaVersionError(record.version);
  }
  const allowedTopKeys = new Set(["version", "revision", "defaults", "sessions"]);
  for (const key of Object.keys(record)) {
    if (!allowedTopKeys.has(key)) {
      throw new Error(`Unknown Domain Pedagogy state field: ${key}`);
    }
  }
  if (typeof record.revision !== "number" || !Number.isSafeInteger(record.revision) || record.revision < 0) {
    throw new Error("Invalid Domain Pedagogy state file: revision must be a non-negative integer.");
  }
  const defaults = parsePedagogyConfig(record.defaults);
  if (!record.sessions || typeof record.sessions !== "object" || Array.isArray(record.sessions)) {
    throw new Error("Invalid Domain Pedagogy state file: sessions must be a map.");
  }
  const rawSessions = record.sessions as Record<string, unknown>;
  const sessions: Record<string, SessionPedagogyConfig> = {};
  for (const [sessionId, sessionValue] of Object.entries(rawSessions)) {
    if (!isValidSessionId(sessionId)) {
      throw new Error(`Invalid saved session ID in Domain Pedagogy state: ${sessionId}`);
    }
    sessions[sessionId] = parsePedagogyConfig(sessionValue);
  }
  return {
    version: STORAGE_SCHEMA_VERSION,
    revision: record.revision,
    defaults,
    sessions,
  };
}

export function cloneStoredState(state: StoredPedagogyState): StoredPedagogyState {
  const sessions: Record<string, SessionPedagogyConfig> = {};
  for (const [id, cfg] of Object.entries(state.sessions)) {
    sessions[id] = cloneConfig(cfg);
  }
  return {
    version: STORAGE_SCHEMA_VERSION,
    revision: state.revision,
    defaults: cloneConfig(state.defaults),
    sessions,
  };
}

export function resolveSessionConfig(
  state: Pick<StoredPedagogyState, "defaults" | "sessions">,
  sessionId?: string | null,
): { config: SessionPedagogyConfig; hasOverride: boolean } {
  if (sessionId && isValidSessionId(sessionId) && Object.hasOwn(state.sessions, sessionId)) {
    const override = state.sessions[sessionId];
    if (override) {
      return { config: cloneConfig(override), hasOverride: true };
    }
  }
  return { config: cloneConfig(state.defaults), hasOverride: false };
}

export function formatCompactPillLabel(
  config: SessionPedagogyConfig,
  inferred?: InferredProfileRecommendation | null,
): string {
  const effectivePrimary =
    config.primaryProfile === "auto" && inferred
      ? inferred.primaryProfile
      : config.primaryProfile;
  const effectiveSecondary =
    config.secondaryProfile ??
    (config.primaryProfile === "auto" && inferred?.secondaryProfile !== effectivePrimary
      ? inferred?.secondaryProfile
      : undefined);

  const primaryShort =
    config.primaryProfile === "auto" && inferred
      ? `Auto→${PROFILE_META[effectivePrimary].shortLabel}`
      : PROFILE_META[effectivePrimary].shortLabel;

  if (effectiveSecondary) {
    const secondaryShort =
      effectiveSecondary === "applied-quant"
        ? "Quant"
        : effectiveSecondary === "model-conditional"
          ? "Econ"
          : effectiveSecondary === "mechanistic"
            ? "Mech"
            : "Ax";
    return `${primaryShort}+${secondaryShort} · ${config.targetDepth}`;
  }
  return `${primaryShort} · ${config.targetDepth}`;
}
