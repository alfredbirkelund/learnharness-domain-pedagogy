import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");

// Preserve sibling data/ and refuse symlinked dist/ or misplaced dist/data/.
try {
  if (fs.lstatSync(output).isSymbolicLink()) {
    throw new Error("Refusing to build into a symlinked dist/ directory.");
  }
  try {
    fs.lstatSync(path.join(output, "data"));
    throw new Error("Refusing to build over misplaced dist/data/.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = {
  absWorkingDir: root,
  bundle: true,
  target: "es2022",
  minify: true,
  legalComments: "eof",
};

const frontend = await build({
  ...common,
  entryPoints: ["src/main.ts"],
  outfile: path.join(output, "main.js"),
  format: "esm",
  platform: "browser",
  metafile: true,
});

const backend = await build({
  ...common,
  entryPoints: ["src/backend.ts"],
  outfile: path.join(output, "backend.cjs"),
  format: "cjs",
  platform: "node",
  metafile: true,
});

for (const file of ["manifest.json", "README.md", "LICENSE"]) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}
fs.copyFileSync(path.join(root, "src", "styles.css"), path.join(output, "styles.css"));

// Collect full notices for any bundled node_modules plus our THIRD-PARTY.md (inline Lucide SVG).
const sections = [fs.readFileSync(path.join(root, "THIRD-PARTY.md"), "utf8").trim()];
const seen = new Set();
for (const meta of [frontend.metafile, backend.metafile]) {
  for (const input of Object.keys(meta.inputs)) {
    const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (!match) continue;
    const folder = path.resolve(root, match[1]);
    if (seen.has(folder)) continue;
    seen.add(folder);
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
    const licenseFiles = fs
      .readdirSync(folder)
      .filter((file) => /^(licen[sc]e|copying)(\.|$)/i.test(file));
    const body = licenseFiles
      .map((file) => fs.readFileSync(path.join(folder, file), "utf8").trim())
      .join("\n\n");
    sections.push(`${pkg.name}@${pkg.version} (${pkg.license ?? "unknown"})\n\n${body}`);
  }
}
fs.writeFileSync(
  path.join(output, "THIRD-PARTY-LICENSES.txt"),
  sections.join("\n\n----------------------------------------\n\n") + "\n",
);

for (const entry of [
  "manifest.json",
  "main.js",
  "backend.cjs",
  "styles.css",
  "LICENSE",
  "README.md",
  "THIRD-PARTY-LICENSES.txt",
]) {
  console.log(`[build] dist/${entry}: ${fs.statSync(path.join(output, entry)).size} bytes`);
}
