import { MAX_FOLDER_NAME_LENGTH, isValidFolderId, type HostFolderSummary } from "./contract.ts";

/** Read-only feature detection for optional host folder APIs on `ctx.learning`.
 * LearnHarness v0.9.2 exposes `listSessions`, `getSession`, `graph`, and `readGraphFile`
 * (without `source-organization.json` or `folderId`). Per plugin authoring guidelines,
 * we never read host internal files from disk; instead we feature-detect any folder metadata
 * that newer hosts may expose on `ctx.learning`. */

const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

interface OptionalHostLearning {
  getSession?: (id: string) => unknown;
  listSessions?: () => unknown;
  listFolders?: () => unknown;
  getSourceOrganization?: () => unknown;
}

function parseFolderSummary(raw: unknown): HostFolderSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isValidFolderId(r.id) || typeof r.name !== "string") return null;
  if (CONTROL_CHAR_RE.test(r.name)) return null;
  const cleanName = r.name.trim().slice(0, MAX_FOLDER_NAME_LENGTH).trim();
  if (!cleanName) return null;
  const parentId =
    r.parentId === null || r.parentId === undefined
      ? null
      : isValidFolderId(r.parentId)
        ? r.parentId
        : null;
  return { id: r.id, name: cleanName, parentId };
}

export function detectHostFolderApi(learning: unknown): {
  supported: boolean;
  folders: HostFolderSummary[];
} {
  if (!learning || typeof learning !== "object") {
    return { supported: false, folders: [] };
  }
  const api = learning as OptionalHostLearning;

  if (typeof api.getSourceOrganization === "function") {
    try {
      const org = api.getSourceOrganization();
      if (org && typeof org === "object" && !Array.isArray(org)) {
        const rawFolders = (org as Record<string, unknown>).folders;
        if (Array.isArray(rawFolders)) {
          const folders = rawFolders
            .map(parseFolderSummary)
            .filter((item): item is HostFolderSummary => item !== null);
          return { supported: true, folders };
        }
      }
      return { supported: true, folders: [] };
    } catch {
      return { supported: false, folders: [] };
    }
  }

  if (typeof api.listFolders === "function") {
    try {
      const rawFolders = api.listFolders();
      if (Array.isArray(rawFolders)) {
        const folders = rawFolders
          .map(parseFolderSummary)
          .filter((item): item is HostFolderSummary => item !== null);
        return { supported: true, folders };
      }
      return { supported: true, folders: [] };
    } catch {
      return { supported: false, folders: [] };
    }
  }

  return { supported: false, folders: [] };
}

export function discoverHostSessionFolderId(
  learning: unknown,
  sessionId: string | null | undefined,
): string | null {
  if (!learning || typeof learning !== "object" || !sessionId) {
    return null;
  }
  const api = learning as OptionalHostLearning;

  // 1. Check getSourceOrganization().placements[sessionId].folderId if exposed.
  if (typeof api.getSourceOrganization === "function") {
    try {
      const org = api.getSourceOrganization();
      if (org && typeof org === "object" && !Array.isArray(org)) {
        const placements = (org as Record<string, unknown>).placements;
        if (placements && typeof placements === "object" && !Array.isArray(placements)) {
          const entry = Object.hasOwn(placements, sessionId)
            ? (placements as Record<string, unknown>)[sessionId]
            : undefined;
          if (entry && typeof entry === "object" && !Array.isArray(entry)) {
            const folderId = (entry as Record<string, unknown>).folderId;
            if (isValidFolderId(folderId)) return folderId;
          }
        }
      }
    } catch {
      // Ignore host feature-detection failures.
    }
  }

  // 2. Check optional folderId directly on getSession(sessionId) if exposed by newer hosts.
  if (typeof api.getSession === "function") {
    try {
      const record = api.getSession(sessionId);
      if (record && typeof record === "object" && !Array.isArray(record)) {
        const folderId = (record as Record<string, unknown>).folderId;
        if (isValidFolderId(folderId)) return folderId;
      }
    } catch {
      // Ignore host feature-detection failures.
    }
  }

  return null;
}
