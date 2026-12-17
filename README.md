# LearnHarness Domain Pedagogy (`learnharness-domain-pedagogy`)

A standalone **LearnHarness v0.9.2 Community Plugin** (API v1, zero core diffs) that adds domain-specific pedagogy profiles, target mastery depth (`L2`–`L5`), starting familiarity calibration, per-session overrides, and a live **Assumptions & Regime Box** side panel.

## Features

- **Domain Pedagogy Profiles (`primaryProfile` + optional `secondaryProfile` blend):**
  - `auto` — Infers the best-fitting epistemology from the learner's goal and attached materials during the probe, emitting a structured handoff recommendation in `probe_done`.
  - `axiomatic` — Math, CS theory, and formal logic (unconditional truths, motivated derivations, hypothesis necessity, counterexamples).
  - `model-conditional` — Economics, Finance, Risk, Strategy, and Business. Explicitly enforces five disciplines:
    1. **Assumptions & Regime Box** before deriving any model-dependent result,
    2. **Comparative statics checks** tracing 1st-order direction and 2nd-order curvature/feedback,
    3. **Assumption-breaking traps** (duration/convexity on callable bonds or non-parallel curve twists, CAPM, Black-Scholes, Modigliani-Miller),
    4. **Order-of-magnitude numerical calibration**,
    5. **Devil's-advocate oral-defense questioning**.
  - `mechanistic` — Biology, Chemistry, Medicine, and empirical sciences (structure-to-function pathways, perturbation predictions, experimental-evidence discrimination).
  - `applied-quant` — Engineering, Econometrics, ML, and coding (dimensional analysis, limiting cases, real-tool verification in Excel/R/Python/IDE, failure-mode tradeoffs).
- **Target Depth (`L2`–`L5`):** `L2` Conceptual/Intuitive, `L3` Applied/Problem-Solving, `L4` Independent Mastery (default), `L5` Formal/Proof/Teach-It.
- **Familiarity Entry Calibration (`familiarityHint`):** `auto`, `blank` (foundation bridges below course floor), `rusty` (fast refresh bracketing), `working` (top-down prerequisite deduction), `exam-polish` (high-ceiling adversarial traps).
- **Legacy-Safe Defaults:** Untouched defaults (`axiomatic` / `L4` / `auto` familiarity, no blend) register zero extra system prompt instructions and write nothing to disk until changed.
- **Session Top-Bar Pill + Restorable `Pedagogy` Side Panel (`Alt+P`):** Per-session selectors, live **Assumptions & Regime Box** viewer extracted from native session records, active epistemology guardrails, and live instruction preview.
- **Versioned Atomic Persistence:** Stores workspace defaults and per-session overrides in `<dataDirectory>/pedagogy-state.json` using atomic temp-file writes and a newer-schema refusal guard.

---

## Development Setup

### 1. Provide the LearnHarness v0.9.2 Type-Only SDK (`.sdk/`)

Choose **either** workflow:

- **Option A — From a local LearnHarness v0.9.2 checkout:**
  ```sh
  # Uses ../learnharness by default, or pass a path / LEARNHARNESS_DIR:
  npm run sdk
  # or explicitly:
  npm run sdk -- /path/to/learnharness
  ```
- **Option B — Without a LearnHarness checkout (Authoring Skill ZIP):**
  1. In LearnHarness, open **Settings → Community plugins → Download authoring skill**.
  2. Extract the ZIP and copy its `types/` directory into `./.sdk/` in this repository.

### 2. Install Dev Dependencies, Typecheck, Test, and Build

```sh
npm install
npm run typecheck
npm test
npm run build
```

---

## Installing in LearnHarness v0.9.2

> Never install into a running app without restarting afterward to reload changed code. Newly installed community plugins start **disabled**; enable the plugin in **Settings → Community plugins** after refreshing.

### Option 1: Portable Local Installer (`npm run install:local`)

Supply the Community plugins directory shown in **Settings → Community plugins** (on Linux desktop, typically `~/.config/LearnHarness/data/plugins`):

```sh
npm run install:local -- "$HOME/.config/LearnHarness/data/plugins"
```

This builds `dist/`, validates the manifest and entries, atomically replaces `<plugins-dir>/learnharness-domain-pedagogy/dist/`, and preserves any sibling `data/` directory.

### Option 2: Manual Install into `~/.config/LearnHarness/data/plugins/learnharness-domain-pedagogy/`

1. Build locally (`npm run build`) or extract a prebuilt release ZIP.
2. Copy the built `dist/` files into:
   ```text
   ~/.config/LearnHarness/data/plugins/learnharness-domain-pedagogy/
     dist/
       manifest.json
       main.js
       backend.cjs
       styles.css
       LICENSE
       README.md
       THIRD-PARTY-LICENSES.txt
     data/          # created automatically by LearnHarness at runtime; preserve across updates
   ```
   ```sh
   mkdir -p ~/.config/LearnHarness/data/plugins/learnharness-domain-pedagogy/dist
   cp -r dist/. ~/.config/LearnHarness/data/plugins/learnharness-domain-pedagogy/dist/
   ```
   *(When updating manually, replace only `dist/` and keep sibling `data/` intact.)*
3. In LearnHarness: **Settings → Community plugins** → disable Restricted mode → click **Refresh** → enable **Domain Pedagogy**.

---

## Packaging & Publishing to the Community Plugin Catalog

### 1. Build & Preflight the Release ZIP

```sh
npm run package
```

This builds `dist/` and writes `release/learnharness-domain-pedagogy-0.1.0.zip` with `dist/` contents at the ZIP root (no symlinks, no `node_modules/`, no `src/`, no `data/`, portable ASCII names, non-ZIP64).

Verify the archive locally before uploading:

```sh
unzip -l release/learnharness-domain-pedagogy-0.1.0.zip
unzip -t release/learnharness-domain-pedagogy-0.1.0.zip
```

Extract to a temporary folder and confirm the archived `manifest.json` (`apiVersion: 1`, `id`, `version`, `minAppVersion`) and all declared entries (`main.js`, `backend.cjs`, `styles.css`) are present and nonempty.

### 2. Publish on GitHub for Automatic Discovery

1. Push the repository to a **public, non-archived GitHub repository** dedicated to this plugin.
2. In the GitHub repository's **About** settings, add the repository topic **`learnharness-plugin`**.
3. Tag the release commit to match `manifest.json`'s `version` (`v0.1.0` or `0.1.0` — use one spelling consistently):
   ```sh
   git tag v0.1.0
   git push origin main --tags
   ```
4. Create a published GitHub **Release** (not a draft or prerelease) at tag `v0.1.0` and upload **exactly one ZIP asset**: `release/learnharness-domain-pedagogy-0.1.0.zip`.

---

## License

AGPL-3.0-only (see [LICENSE](LICENSE) and [THIRD-PARTY.md](THIRD-PARTY.md)).
