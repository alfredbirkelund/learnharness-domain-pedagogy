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

export const SYLLABUS_STATUSES = ["queued", "active", "done"] as const;
export type SyllabusItemStatus = (typeof SYLLABUS_STATUSES)[number];

export interface SyllabusItem {
  id: string;
  title: string;
  parentId?: string;
  attachedPaths: string[];
  status: SyllabusItemStatus;
  notes?: string;
}

export interface FolderContextConfig {
  folderId: string;
  name: string;
  pedagogy: SessionPedagogyConfig;
  instructions: string;
  attachedPaths: string[];
  syllabusChecklist: SyllabusItem[];
  updatedAt: string;
}

export interface HostFolderSummary {
  id: string;
  name: string;
  parentId: string | null;
}

export type PedagogySource = "session" | "folder" | "default";
export type FolderBindingSource = "explicit" | "host" | "none";

export const STORAGE_SCHEMA_VERSION = 2 as const;

export const MAX_FOLDERS = 100;
export const MAX_FOLDER_NAME_LENGTH = 120;
export const MAX_FOLDER_INSTRUCTIONS_LENGTH = 12_000;
export const MAX_FOLDER_PATHS = 50;
export const MAX_SYLLABUS_ITEMS = 200;
export const MAX_SYLLABUS_TITLE_LENGTH = 160;
export const MAX_SYLLABUS_NOTES_LENGTH = 1_000;
export const MAX_SYLLABUS_ITEM_PATHS = 20;
export const MAX_PATH_LENGTH = 1_024;
export const MAX_SESSIONS = 2_000;

export interface StoredPedagogyState {
  version: typeof STORAGE_SCHEMA_VERSION;
  revision: number;
  defaults: SessionPedagogyConfig;
  sessions: Record<string, SessionPedagogyConfig>;
  folders: Record<string, FolderContextConfig>;
  sessionFolders: Record<string, string>;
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
  isLegacyPassthrough: boolean;
  prober: string | null;
  teacher: string | null;
  practice: string | null;
}

export interface PluginStateSnapshot {
  version: typeof STORAGE_SCHEMA_VERSION;
  revision: number;
  defaults: SessionPedagogyConfig;
  sessions: Record<string, SessionPedagogyConfig>;
  folders: Record<string, FolderContextConfig>;
  sessionFolders: Record<string, string>;
  hostFolders: HostFolderSummary[];
  hostFolderApiSupported: boolean;
  activeSessionId: string | null;
}

export interface ResolvedSessionContext {
  config: SessionPedagogyConfig;
  pedagogySource: PedagogySource;
  hasOverride: boolean;
  basePedagogy: SessionPedagogyConfig;
  folder: FolderContextConfig | null;
  folderId: string | null;
  bindingSource: FolderBindingSource;
}

export interface SessionPedagogySnapshot {
  sessionId: string;
  effective: SessionPedagogyConfig;
  pedagogySource: PedagogySource;
  hasOverride: boolean;
  basePedagogy: SessionPedagogyConfig;
  defaults: SessionPedagogyConfig;
  folder: FolderContextConfig | null;
  folderId: string | null;
  hostFolderId: string | null;
  bindingSource: FolderBindingSource;
  inferredFromProbe: InferredProfileRecommendation | null;
  isLegacyDefault: boolean;
  isLegacyPassthrough: boolean;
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
  folders: Object.freeze({}),
  sessionFolders: Object.freeze({}),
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

export const SYLLABUS_STATUS_META: Readonly<
  Record<SyllabusItemStatus, { id: SyllabusItemStatus; label: string; color: string }>
> = Object.freeze({
  queued: { id: "queued", label: "Queued", color: "#6b7280" },
  active: { id: "active", label: "Active", color: "#d98a2b" },
  done: { id: "done", label: "Done", color: "#2ea897" },
});

const PROFILE_SET = new Set<string>(DOMAIN_PROFILES);
const CONCRETE_PROFILE_SET = new Set<string>(CONCRETE_PROFILES);
const DEPTH_SET = new Set<string>(TARGET_DEPTHS);
const FAMILIARITY_SET = new Set<string>(FAMILIARITY_HINTS);
const SYLLABUS_STATUS_SET = new Set<string>(SYLLABUS_STATUSES);

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,250}$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// Disallow any ASCII control characters (including NUL, CR, LF, DEL) in single-line strings and paths.
const ANY_CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
// Allow tab (\x09), LF (\x0A), and CR (\x0D) in multiline text; reject NUL and all other control chars.
const MULTILINE_CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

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

export function isSyllabusItemStatus(value: unknown): value is SyllabusItemStatus {
  return typeof value === "string" && SYLLABUS_STATUS_SET.has(value);
}

export function nextSyllabusStatus(status: SyllabusItemStatus): SyllabusItemStatus {
  if (status === "queued") return "active";
  if (status === "active") return "done";
  return "queued";
}

export function isValidSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SESSION_ID_RE.test(value) &&
    !RESERVED_NAME_RE.test(value) &&
    !FORBIDDEN_KEYS.has(value)
  );
}

export function isValidFolderId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ENTITY_ID_RE.test(value) &&
    !value.endsWith(".") &&
    !RESERVED_NAME_RE.test(value) &&
    !FORBIDDEN_KEYS.has(value)
  );
}

export function isValidSyllabusItemId(value: unknown): value is string {
  return isValidFolderId(value);
}

export function slugifyEntityId(label: string, existingIds: Iterable<string> = [], fallback = "item"): string {
  const taken = new Set(existingIds);
  const raw = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = raw && isValidFolderId(raw) ? raw : fallback;
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base.slice(0, 56)}-${i}`;
    if (!taken.has(candidate) && isValidFolderId(candidate)) return candidate;
  }
  throw new Error("Could not allocate a unique identifier.");
}

export function isLegacyDefaultConfig(config: SessionPedagogyConfig): boolean {
  return (
    config.primaryProfile === DEFAULT_PEDAGOGY_CONFIG.primaryProfile &&
    config.secondaryProfile === undefined &&
    config.targetDepth === DEFAULT_PEDAGOGY_CONFIG.targetDepth &&
    config.familiarityHint === DEFAULT_PEDAGOGY_CONFIG.familiarityHint
  );
}

export function isLegacyPassthrough(
  config: SessionPedagogyConfig,
  folder: FolderContextConfig | null | undefined,
): boolean {
  return !folder && isLegacyDefaultConfig(config);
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

export function cloneSyllabusItem(item: SyllabusItem): SyllabusItem {
  return {
    id: item.id,
    title: item.title,
    ...(item.parentId !== undefined ? { parentId: item.parentId } : {}),
    attachedPaths: [...item.attachedPaths],
    status: item.status,
    ...(item.notes !== undefined ? { notes: item.notes } : {}),
  };
}

export function cloneFolderContext(folder: FolderContextConfig): FolderContextConfig {
  return {
    folderId: folder.folderId,
    name: folder.name,
    pedagogy: cloneConfig(folder.pedagogy),
    instructions: folder.instructions,
    attachedPaths: [...folder.attachedPaths],
    syllabusChecklist: folder.syllabusChecklist.map(cloneSyllabusItem),
    updatedAt: folder.updatedAt,
  };
}

/** Validate and normalize a local file or folder path (rejects NUL/control chars, blanks, and overlong paths). */
export function normalizeAttachedPath(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Attached path must be a string.");
  }
  if (ANY_CONTROL_CHAR_RE.test(value)) {
    throw new Error("Attached path must not contain NUL bytes or control characters.");
  }
  let normalized = value.trim();
  if (!normalized) {
    throw new Error("Attached path must not be blank.");
  }
  if (normalized.length > MAX_PATH_LENGTH) {
    throw new Error(`Attached path exceeds ${MAX_PATH_LENGTH} characters.`);
  }
  // Collapse redundant repeated forward slashes (preserving leading UNC '//' or Windows '\\').
  if (normalized.startsWith("//")) {
    normalized = "//" + normalized.slice(2).replace(/\/{2,}/g, "/");
  } else {
    normalized = normalized.replace(/\/{2,}/g, "/");
  }
  // Trim trailing separator on non-root paths (preserve '/', 'C:\\', 'C:/').
  if (normalized.length > 1 && normalized.endsWith("/") && !/^[A-Za-z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  if (normalized.length > 3 && normalized.endsWith("\\") && !/^[A-Za-z]:\\$/.test(normalized)) {
    normalized = normalized.replace(/\\+$/, "");
  }
  if (!normalized) {
    throw new Error("Attached path must not be blank.");
  }
  return normalized;
}

export function parseAttachedPaths(value: unknown, maxCount: number, label = "attachedPaths"): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array.`);
  }
  if (value.length > maxCount) {
    throw new Error(`${label} exceeds maximum of ${maxCount} entries.`);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of value) {
    const clean = normalizeAttachedPath(raw);
    if (!seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

function parseSingleLineText(value: unknown, maxLen: number, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string.`);
  }
  if (ANY_CONTROL_CHAR_RE.test(value)) {
    throw new Error(`${label} must not contain control characters.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} must not be blank.`);
  }
  if (trimmed.length > maxLen) {
    throw new Error(`${label} exceeds ${maxLen} characters.`);
  }
  return trimmed;
}

function parseMultilineText(value: unknown, maxLen: number, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string.`);
  }
  if (MULTILINE_CONTROL_CHAR_RE.test(value)) {
    throw new Error(`${label} must not contain NUL bytes or unsupported control characters.`);
  }
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (normalized.length > maxLen) {
    throw new Error(`${label} exceeds ${maxLen} characters.`);
  }
  return normalized;
}

export function parseSyllabusItem(value: unknown): SyllabusItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Syllabus item must be an object.");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set(["id", "title", "parentId", "attachedPaths", "status", "notes"]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown syllabus item field: ${key}`);
    }
  }
  if (!isValidSyllabusItemId(record.id)) {
    throw new Error(`Invalid syllabus item id: ${String(record.id)}`);
  }
  const title = parseSingleLineText(record.title, MAX_SYLLABUS_TITLE_LENGTH, "Syllabus item title");
  let parentId: string | undefined;
  if (record.parentId !== undefined && record.parentId !== null && record.parentId !== "") {
    if (!isValidSyllabusItemId(record.parentId)) {
      throw new Error(`Invalid syllabus item parentId: ${String(record.parentId)}`);
    }
    if (record.parentId === record.id) {
      throw new Error(`Syllabus item ${record.id} cannot be its own parent.`);
    }
    parentId = record.parentId;
  }
  const attachedPaths =
    record.attachedPaths === undefined
      ? []
      : parseAttachedPaths(record.attachedPaths, MAX_SYLLABUS_ITEM_PATHS, "Syllabus item attachedPaths");
  if (!isSyllabusItemStatus(record.status)) {
    throw new Error(`Invalid syllabus item status: ${String(record.status)}`);
  }
  let notes: string | undefined;
  if (record.notes !== undefined && record.notes !== null && record.notes !== "") {
    const cleanNotes = parseMultilineText(record.notes, MAX_SYLLABUS_NOTES_LENGTH, "Syllabus item notes");
    if (cleanNotes.length > 0) notes = cleanNotes;
  }
  return {
    id: record.id,
    title,
    ...(parentId !== undefined ? { parentId } : {}),
    attachedPaths,
    status: record.status,
    ...(notes !== undefined ? { notes } : {}),
  };
}

export function parseSyllabusChecklist(value: unknown): SyllabusItem[] {
  if (!Array.isArray(value)) {
    throw new Error("syllabusChecklist must be an array.");
  }
  if (value.length > MAX_SYLLABUS_ITEMS) {
    throw new Error(`syllabusChecklist exceeds maximum of ${MAX_SYLLABUS_ITEMS} items.`);
  }
  const items: SyllabusItem[] = [];
  const byId = new Map<string, SyllabusItem>();
  for (const raw of value) {
    const item = parseSyllabusItem(raw);
    if (byId.has(item.id)) {
      throw new Error(`Duplicate syllabus item id: ${item.id}`);
    }
    byId.set(item.id, item);
    items.push(item);
  }
  // Verify every parentId exists and there are zero hierarchy cycles.
  for (const item of items) {
    const visited = new Set<string>([item.id]);
    let cursor = item.parentId;
    while (cursor !== undefined) {
      const parent = byId.get(cursor);
      if (!parent) {
        throw new Error(`Syllabus item ${item.id} references unknown parentId: ${cursor}`);
      }
      if (visited.has(parent.id)) {
        throw new Error(`Cycle detected in syllabusChecklist involving item ${item.id}.`);
      }
      visited.add(parent.id);
      cursor = parent.parentId;
    }
  }
  return items;
}

export function parseFolderContextConfig(
  value: unknown,
  options?: { defaultUpdatedAt?: string },
): FolderContextConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Folder context configuration must be an object.");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "folderId",
    "name",
    "pedagogy",
    "instructions",
    "attachedPaths",
    "syllabusChecklist",
    "updatedAt",
  ]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown folder context field: ${key}`);
    }
  }
  if (!isValidFolderId(record.folderId)) {
    throw new Error(`Invalid folderId: ${String(record.folderId)}`);
  }
  const name = parseSingleLineText(record.name, MAX_FOLDER_NAME_LENGTH, "Folder name");
  const pedagogy = parsePedagogyConfig(record.pedagogy);
  const instructions =
    record.instructions === undefined
      ? ""
      : parseMultilineText(record.instructions, MAX_FOLDER_INSTRUCTIONS_LENGTH, "Folder instructions");
  const attachedPaths =
    record.attachedPaths === undefined
      ? []
      : parseAttachedPaths(record.attachedPaths, MAX_FOLDER_PATHS, "Folder attachedPaths");
  const syllabusChecklist =
    record.syllabusChecklist === undefined ? [] : parseSyllabusChecklist(record.syllabusChecklist);

  let updatedAt: string;
  if (record.updatedAt === undefined && options?.defaultUpdatedAt) {
    updatedAt = options.defaultUpdatedAt;
  } else {
    updatedAt = parseSingleLineText(record.updatedAt, 64, "Folder updatedAt");
  }

  return {
    folderId: record.folderId,
    name,
    pedagogy,
    instructions,
    attachedPaths,
    syllabusChecklist,
    updatedAt,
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
  const allowedTopKeys =
    record.version === 1
      ? new Set(["version", "revision", "defaults", "sessions"])
      : new Set(["version", "revision", "defaults", "sessions", "folders", "sessionFolders"]);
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
  const sessionEntries = Object.entries(rawSessions);
  if (sessionEntries.length > MAX_SESSIONS) {
    throw new Error(`Invalid Domain Pedagogy state file: sessions exceeds ${MAX_SESSIONS}.`);
  }
  const sessions: Record<string, SessionPedagogyConfig> = {};
  for (const [sessionId, sessionValue] of sessionEntries) {
    if (!isValidSessionId(sessionId)) {
      throw new Error(`Invalid saved session ID in Domain Pedagogy state: ${sessionId}`);
    }
    sessions[sessionId] = parsePedagogyConfig(sessionValue);
  }

  // Schema v1 -> v2 lossless migration.
  if (record.version === 1) {
    return {
      version: STORAGE_SCHEMA_VERSION,
      revision: record.revision,
      defaults,
      sessions,
      folders: {},
      sessionFolders: {},
    };
  }

  if (!record.folders || typeof record.folders !== "object" || Array.isArray(record.folders)) {
    throw new Error("Invalid Domain Pedagogy state file: folders must be a map.");
  }
  const rawFolders = record.folders as Record<string, unknown>;
  const folderEntries = Object.entries(rawFolders);
  if (folderEntries.length > MAX_FOLDERS) {
    throw new Error(`Invalid Domain Pedagogy state file: folders exceeds ${MAX_FOLDERS}.`);
  }
  const folders: Record<string, FolderContextConfig> = {};
  for (const [key, folderValue] of folderEntries) {
    if (!isValidFolderId(key)) {
      throw new Error(`Invalid saved folder ID in Domain Pedagogy state: ${key}`);
    }
    const parsedFolder = parseFolderContextConfig(folderValue);
    if (parsedFolder.folderId !== key) {
      throw new Error(`Mismatched folderId key (${key} !== ${parsedFolder.folderId}).`);
    }
    folders[key] = parsedFolder;
  }

  if (
    !record.sessionFolders ||
    typeof record.sessionFolders !== "object" ||
    Array.isArray(record.sessionFolders)
  ) {
    throw new Error("Invalid Domain Pedagogy state file: sessionFolders must be a map.");
  }
  const rawSessionFolders = record.sessionFolders as Record<string, unknown>;
  const bindingEntries = Object.entries(rawSessionFolders);
  if (bindingEntries.length > MAX_SESSIONS) {
    throw new Error(`Invalid Domain Pedagogy state file: sessionFolders exceeds ${MAX_SESSIONS}.`);
  }
  const sessionFolders: Record<string, string> = {};
  for (const [sessionId, folderId] of bindingEntries) {
    if (!isValidSessionId(sessionId)) {
      throw new Error(`Invalid session ID in sessionFolders: ${sessionId}`);
    }
    if (!isValidFolderId(folderId) || !Object.hasOwn(folders, folderId)) {
      throw new Error(`Session ${sessionId} references unknown folderId: ${String(folderId)}`);
    }
    sessionFolders[sessionId] = folderId;
  }

  return {
    version: STORAGE_SCHEMA_VERSION,
    revision: record.revision,
    defaults,
    sessions,
    folders,
    sessionFolders,
  };
}

export function cloneStoredState(state: StoredPedagogyState): StoredPedagogyState {
  const sessions: Record<string, SessionPedagogyConfig> = {};
  for (const [id, cfg] of Object.entries(state.sessions)) {
    sessions[id] = cloneConfig(cfg);
  }
  const folders: Record<string, FolderContextConfig> = {};
  for (const [id, folder] of Object.entries(state.folders)) {
    folders[id] = cloneFolderContext(folder);
  }
  const sessionFolders: Record<string, string> = {};
  for (const [sid, fid] of Object.entries(state.sessionFolders)) {
    sessionFolders[sid] = fid;
  }
  return {
    version: STORAGE_SCHEMA_VERSION,
    revision: state.revision,
    defaults: cloneConfig(state.defaults),
    sessions,
    folders,
    sessionFolders,
  };
}

/** Resolve full session context with deterministic precedence:
 *  effectivePedagogy = explicit per-session override > bound folder pedagogy > workspace defaults. */
export function resolveSessionContext(
  state: Pick<StoredPedagogyState, "defaults" | "sessions" | "folders" | "sessionFolders">,
  sessionId?: string | null,
  hostFolderId?: string | null,
): ResolvedSessionContext {
  let folder: FolderContextConfig | null = null;
  let folderId: string | null = null;
  let bindingSource: FolderBindingSource = "none";

  if (sessionId && isValidSessionId(sessionId)) {
    const explicitId = Object.hasOwn(state.sessionFolders, sessionId)
      ? state.sessionFolders[sessionId]
      : undefined;
    if (explicitId && Object.hasOwn(state.folders, explicitId) && state.folders[explicitId]) {
      folder = cloneFolderContext(state.folders[explicitId]!);
      folderId = explicitId;
      bindingSource = "explicit";
    } else if (
      hostFolderId &&
      isValidFolderId(hostFolderId) &&
      Object.hasOwn(state.folders, hostFolderId) &&
      state.folders[hostFolderId]
    ) {
      folder = cloneFolderContext(state.folders[hostFolderId]!);
      folderId = hostFolderId;
      bindingSource = "host";
    }
  }

  const basePedagogy = folder ? cloneConfig(folder.pedagogy) : cloneConfig(state.defaults);

  if (sessionId && isValidSessionId(sessionId) && Object.hasOwn(state.sessions, sessionId)) {
    const override = state.sessions[sessionId];
    if (override) {
      return {
        config: cloneConfig(override),
        pedagogySource: "session",
        hasOverride: true,
        basePedagogy,
        folder,
        folderId,
        bindingSource,
      };
    }
  }

  if (folder) {
    return {
      config: cloneConfig(folder.pedagogy),
      pedagogySource: "folder",
      hasOverride: false,
      basePedagogy,
      folder,
      folderId,
      bindingSource,
    };
  }

  return {
    config: cloneConfig(state.defaults),
    pedagogySource: "default",
    hasOverride: false,
    basePedagogy,
    folder: null,
    folderId: null,
    bindingSource: "none",
  };
}

/** Backwards-compatible wrapper returning effective config and override status. */
export function resolveSessionConfig(
  state: Pick<StoredPedagogyState, "defaults" | "sessions"> &
    Partial<Pick<StoredPedagogyState, "folders" | "sessionFolders">>,
  sessionId?: string | null,
  hostFolderId?: string | null,
): { config: SessionPedagogyConfig; hasOverride: boolean } {
  const resolved = resolveSessionContext(
    {
      defaults: state.defaults,
      sessions: state.sessions,
      folders: state.folders ?? {},
      sessionFolders: state.sessionFolders ?? {},
    },
    sessionId,
    hostFolderId,
  );
  return { config: resolved.config, hasOverride: resolved.hasOverride };
}

export function formatFolderShortLabel(name: string, maxChars = 11): string {
  const clean = name.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function formatCompactPillLabel(
  config: SessionPedagogyConfig,
  inferred?: InferredProfileRecommendation | null,
  folderName?: string | null,
): string {
  const effectivePrimary =
    config.primaryProfile === "auto" && inferred
      ? inferred.primaryProfile
      : config.primaryProfile;
  const rawSecondary =
    config.secondaryProfile ??
    (config.primaryProfile === "auto" ? inferred?.secondaryProfile : undefined);
  const effectiveSecondary =
    rawSecondary && rawSecondary !== effectivePrimary ? rawSecondary : undefined;

  const primaryShort =
    config.primaryProfile === "auto" && inferred
      ? `Auto→${PROFILE_META[effectivePrimary].shortLabel}`
      : PROFILE_META[effectivePrimary].shortLabel;

  let pedagogyLabel: string;
  if (effectiveSecondary) {
    const secondaryShort =
      effectiveSecondary === "applied-quant"
        ? "Quant"
        : effectiveSecondary === "model-conditional"
          ? "Econ"
          : effectiveSecondary === "mechanistic"
            ? "Mech"
            : "Ax";
    pedagogyLabel = `${primaryShort}+${secondaryShort} · ${config.targetDepth}`;
  } else {
    pedagogyLabel = `${primaryShort} · ${config.targetDepth}`;
  }

  const trimmedFolder = folderName?.trim();
  if (!trimmedFolder) {
    return pedagogyLabel;
  }

  // Keep top-bar pill compact within the 192px LearnHarness slot budget.
  const compactPrimary =
    effectivePrimary === "model-conditional"
      ? "Econ"
      : effectivePrimary === "applied-quant"
        ? "Quant"
        : effectivePrimary === "mechanistic"
          ? "Mech"
          : effectivePrimary === "axiomatic"
            ? "Ax"
            : "Auto";
  const compactPedagogy = effectiveSecondary
    ? `${compactPrimary}+${effectiveSecondary === "applied-quant" ? "Q" : effectiveSecondary === "model-conditional" ? "E" : effectiveSecondary === "mechanistic" ? "M" : "A"}·${config.targetDepth}`
    : `${compactPrimary}·${config.targetDepth}`;

  return `${formatFolderShortLabel(trimmedFolder, 10)} · ${compactPedagogy}`;
}
