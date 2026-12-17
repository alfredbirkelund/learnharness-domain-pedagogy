import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_STORAGE_STATE,
  cloneStoredState,
  parseStoredState,
  type StoredPedagogyState,
} from "./contract.ts";

export const STATE_FILENAME = "pedagogy-state.json";

const utf8Strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

function assertSafeDirectory(directory: string): void {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("Domain Pedagogy data directory must be a regular directory, not a symlink.");
  }
}

export function readStoredState(dataDirectory: string): {
  state: StoredPedagogyState;
  exists: boolean;
} {
  assertSafeDirectory(dataDirectory);
  const file = path.join(dataDirectory, STATE_FILENAME);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (isMissing(error)) {
      return { state: cloneStoredState(DEFAULT_STORAGE_STATE), exists: false };
    }
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("Domain Pedagogy state file must be a regular file, not a symlink or directory.");
  }
  const bytes = fs.readFileSync(file);
  const text = utf8Strict.decode(bytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Corrupt Domain Pedagogy state file (refusing to overwrite): ${(error as Error).message}`,
      { cause: error },
    );
  }
  return { state: parseStoredState(parsed), exists: true };
}

/** Atomically write validated state to <dataDirectory>/pedagogy-state.json.
 * Never mutates an existing file if validation fails or rename fails. */
export function writeStoredStateAtomic(
  dataDirectory: string,
  nextState: StoredPedagogyState,
): StoredPedagogyState {
  const validated = parseStoredState(nextState);
  assertSafeDirectory(dataDirectory);
  fs.mkdirSync(dataDirectory, { recursive: true });
  assertSafeDirectory(dataDirectory);

  const file = path.join(dataDirectory, STATE_FILENAME);
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    throw new Error("Refusing to write Domain Pedagogy state through a symlink.");
  }
  if (existing && !existing.isFile()) {
    throw new Error("Refusing to write Domain Pedagogy state: target path is not a regular file.");
  }

  const payload = JSON.stringify(validated, null, 2) + "\n";
  const temporary = path.join(dataDirectory, `.pedagogy-state-${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, payload, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return cloneStoredState(validated);
}
