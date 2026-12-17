/** Package built dist/ contents at ZIP root for LearnHarness Community Plugin Catalog.
 * Pure Node (node:zlib), single-volume, non-ZIP64, deterministic, regular files only. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const MAX_COMPRESSED_ARCHIVE = 16 * 1024 * 1024;
const MAX_EXPANDED_TOTAL = 48 * 1024 * 1024;
const MAX_EXPANDED_FILE = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 32 * 1024;
const MAX_ENTRIES = 768;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RESERVED_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.zip$/;
const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_RE = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const FORBIDDEN_SEGMENTS = new Set(["data", "node_modules", ".git", "src"]);

const root = fileURLToPath(new URL("../", import.meta.url));
const distDir = path.join(root, "dist");
const releaseDir = path.join(root, "release");

function collectDistFiles(dir, relPrefix = "") {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing non-directory or symlink: ${dir}`);
  }
  const files = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const entryStat = fs.lstatSync(full);
    if (entryStat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in dist/: ${full}`);
    }
    const lowered = name.toLowerCase();
    if (
      FORBIDDEN_SEGMENTS.has(lowered) ||
      /^(?:\.env(?:\..*)?|auth\.json|.*-credentials\.json.*)$/i.test(name)
    ) {
      throw new Error(`Refusing non-distributable entry in dist/: ${name}`);
    }
    if (!SEGMENT_RE.test(name) || name.endsWith(".") || RESERVED_RE.test(name)) {
      throw new Error(`Non-portable member name in dist/: ${name}`);
    }
    const rel = relPrefix ? `${relPrefix}/${name}` : name;
    if (rel.length > 240 || rel.split("/").length > 16) {
      throw new Error(`Member path exceeds catalog limits: ${rel}`);
    }
    if (entryStat.isDirectory()) {
      if (rel !== "assets" && !rel.startsWith("assets/")) {
        throw new Error(`Unexpected subdirectory in dist/ (only assets/ allowed): ${rel}`);
      }
      files.push(...collectDistFiles(full, rel));
    } else if (entryStat.isFile()) {
      files.push({ name: rel, full });
    } else {
      throw new Error(`Refusing non-regular file in dist/: ${full}`);
    }
  }
  return files;
}

function writeZip(entries) {
  // Fixed DOS timestamp (2026-01-01 00:00:00) for reproducible builds.
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const utf8Flag = 0x0800;
  const regularFileAttrs = (0o100644 << 16) >>> 0;

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const raw = entry.bytes;
    const checksum = crc32(raw) >>> 0;
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(utf8Flag, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(utf8Flag, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(regularFileAttrs, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBytes, payload);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const files = collectDistFiles(distDir);
if (files.length === 0 || files.length > MAX_ENTRIES) {
  throw new Error(`Invalid entry count in dist/: ${files.length}`);
}

const seenCase = new Set();
let totalExpanded = 0;
const entries = files.map(({ name, full }) => {
  const folded = name.toLowerCase();
  if (seenCase.has(folded)) throw new Error(`Case-colliding member in dist/: ${name}`);
  seenCase.add(folded);
  const bytes = fs.readFileSync(full);
  if (bytes.length > MAX_EXPANDED_FILE) {
    throw new Error(`File exceeds 16 MiB expanded limit: ${name}`);
  }
  totalExpanded += bytes.length;
  return { name, bytes };
});

if (totalExpanded > MAX_EXPANDED_TOTAL) {
  throw new Error(`Expanded archive size ${totalExpanded} exceeds 48 MiB limit.`);
}

const manifestEntry = entries.find((entry) => entry.name === "manifest.json");
if (!manifestEntry || manifestEntry.bytes.length > MAX_MANIFEST_BYTES) {
  throw new Error("Missing or oversized dist/manifest.json.");
}
const manifest = JSON.parse(manifestEntry.bytes.toString("utf8"));
if (!PLUGIN_ID_RE.test(manifest.id) || manifest.id.length > 80) {
  throw new Error(`Invalid manifest id: ${manifest.id}`);
}
if (manifest.apiVersion !== 1 || !VERSION_RE.test(manifest.version) || !VERSION_RE.test(manifest.minAppVersion)) {
  throw new Error("Invalid manifest apiVersion/version/minAppVersion.");
}
for (const key of ["main", "backend", "styles"]) {
  if (!manifest[key]) continue;
  const entry = entries.find((item) => item.name === manifest[key]);
  if (!entry || entry.bytes.length === 0) {
    throw new Error(`Declared manifest entry missing or empty: ${manifest[key]}`);
  }
}

const assetName = `${manifest.id}-${manifest.version}.zip`;
if (!ASSET_NAME_RE.test(assetName)) {
  throw new Error(`Invalid release ZIP asset name: ${assetName}`);
}

const zipBuffer = writeZip(entries);
if (zipBuffer.length > MAX_COMPRESSED_ARCHIVE) {
  throw new Error(`Compressed archive size ${zipBuffer.length} exceeds 16 MiB limit.`);
}

fs.mkdirSync(releaseDir, { recursive: true });
const outPath = path.join(releaseDir, assetName);
fs.writeFileSync(outPath, zipBuffer);
const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
console.log(`[package] ${outPath}`);
console.log(`[package] entries=${entries.length} expanded=${totalExpanded}B compressed=${zipBuffer.length}B sha256=${sha256}`);
