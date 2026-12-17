/** Generate the local type-only LearnHarness Plugin API v1 SDK into ./.sdk
 * from a local LearnHarness checkout (env LEARNHARNESS_DIR, CLI arg, or ../learnharness).
 * Outside a checkout, copy the downloaded authoring skill's types/ into ./.sdk instead. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = path.resolve(
  process.argv[2] ?? process.env.LEARNHARNESS_DIR ?? path.join(root, "..", "learnharness"),
);
const generator = path.join(checkout, "scripts", "build-plugin-types.mjs");
const output = path.join(root, ".sdk");

if (!fs.existsSync(generator)) {
  console.error(
    [
      `[sdk] LearnHarness checkout not found at: ${checkout}`,
      "Either:",
      "  1. Pass a LearnHarness checkout path: npm run sdk -- /path/to/learnharness",
      "     (or set LEARNHARNESS_DIR=/path/to/learnharness), OR",
      "  2. Download the Plugin Authoring Skill ZIP from LearnHarness (Settings -> Community plugins)",
      "     and copy its types/ directory into ./.sdk before running npm install.",
    ].join("\n"),
  );
  process.exit(1);
}

const result = spawnSync(process.execPath, [generator, output], {
  cwd: root,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
