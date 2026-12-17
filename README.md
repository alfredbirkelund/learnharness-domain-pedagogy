# LearnHarness Domain Pedagogy (`learnharness-domain-pedagogy`)

A standalone **LearnHarness v0.9.2 Community Plugin** (API v1, zero core diffs) that adds domain-specific pedagogy profiles, target mastery depth (`L2`–`L5`), starting familiarity calibration, **Claude-Projects-style Folder Contexts** (course instructions, bound local file/folder paths, and an interactive syllabus checklist), and a live **Assumptions & Regime Box** side panel.

## Features

- **Claude-Projects-Style Folder Contexts (Course Projects):**
  - Bind custom course instructions, Domain Pedagogy + Target Depth + Familiarity defaults, local file/folder paths (e.g., `"/courses/risk/syllabus.md"`, `"/courses/risk/lectures"`), and a nested **Syllabus Checklist** (`queued` / `active` / `done`) directly to course folders.
  - Every **Prober**, **Teacher**, and **Practice** turn inside a bound session automatically receives:
    1. The resolved Domain Pedagogy Profile, optional blend, Target Depth (`L2`–`L5`), and Familiarity Hint instructions,
    2. The folder's custom course instructions,
    3. A deduplicated list of bound material paths (folder paths + paths attached to `active` syllabus items), instructing the agent to inspect materials on demand with LearnHarness's built-in read-only tools (`ls`, `find`, `grep`, `read`, and `pdf` for local PDFs),
    4. Live syllabus progress (`active` topics with bound paths and notes, upcoming `queued` topics, and a compact completed count/summary of `done` topics).
  - **Deterministic Precedence:**
    `effectivePedagogy = Explicit Per-Session Override > Bound Folder Pedagogy > Workspace Default`.
    Bound sessions show `"Inherited from <Folder>"` vs `"Session Override"` with a 1-click **"Reset to folder default"** button.
  - **Interactive `ctx.ui.mountTree` Syllabus Checklist:** Rendered inside the `Pedagogy` side panel using LearnHarness's native shared tree widget (keyboard arrow navigation, Space/checkbox or status pill click to cycle `queued → active → done → queued`, nested parent/child topics, and bound file badges).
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
- **Legacy-Safe Passthrough:** When a session has **no** bound Folder Context and untouched default pedagogy (`axiomatic` / `L4` / `auto` familiarity, no blend), the plugin registers **zero** extra system instructions and writes nothing to disk until changed.
- **Session Top-Bar Pill + Restorable `Pedagogy` Side Panel (`Alt+P`):** Compact top-bar pill (within LearnHarness's 192px cap) displaying active folder label + profile/depth, instant per-session folder binding selector, quick attached path add/remove (with feature-detected desktop folder picker `window.lh.chooseAttachmentFolder` when available), `mountTree` syllabus checklist, live **Assumptions & Regime Box** viewer, and compiled instruction preview.
- **Versioned Atomic Persistence (`schemaVersion: 2`):** Stores workspace defaults, per-session overrides, folder contexts, and session-to-folder bindings in `<dataDirectory>/pedagogy-state.json` via atomic temp-file writes (`fsync` + `rename`) with symlink guards, lossless migration from `v0.1.0` (`version: 1`) state files, and refusal of unknown newer schemas (`version > 2`).

---

## How Folder Resolution Works on LearnHarness v0.9.2

In **LearnHarness v0.9.2**, the public read-only `ctx.learning` API (`PluginLearningData`) exposes:
- `directory` (learning-data root),
- `listSessions()` and `getSession(id)` (session records and summaries without a `folderId` field),
- `graph()` and `readGraphFile(name)` (allowlisted strictly to `nodes.jsonl`, `chains.jsonl`, `sessions.jsonl`, `coverage.jsonl`, `sources.json`, `positions.json`, `render-settings.json`, and `format.json`).

`ctx.learning` in `v0.9.2` does **not** expose sidebar folder placement (`source-organization.json`, `listFolders`, or `session.folderId`). In accordance with LearnHarness's plugin authoring guidelines (*never read raw host files behind `ctx.learning`*), this plugin never touches host internal files. Instead:

1. **Explicit Per-Session Folder Binding (Works Today on v0.9.2):** Configure Folder Contexts in **Settings → Domain Pedagogy**, then bind any session to a folder from the **Pedagogy** side panel's **Folder / Course Context** selector. Bindings persist cleanly inside plugin-owned `ctx.dataDirectory` and route synchronously on `turn-started`.
2. **Forward-Compatible Host Folder Discovery:** On activation and `turn-started`, the backend safely feature-detects optional read-only folder metadata if exposed by a future LearnHarness version (`ctx.learning.getSourceOrganization()`, `ctx.learning.listFolders()`, or `session.folderId`). When present, sessions inherit matching configured Folder Contexts automatically without extra binding clicks; explicit plugin bindings always remain available as an override.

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

This builds `dist/`, validates the manifest and entries, atomically replaces `<plugins-dir>/learnharness-domain-pedagogy/dist/`, and preserves any sibling `data/` directory (migrating `v0.1.0` state losslessly on read).

### Option 2: Manual Install into `<plugins-directory>/learnharness-domain-pedagogy/`

1. Build locally (`npm run build`) or extract a prebuilt release ZIP.
2. Copy the built `dist/` files into:
   ```text
   <plugins-directory>/learnharness-domain-pedagogy/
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
   *(When updating manually, replace only `dist/` and keep sibling `data/` intact.)*
3. In LearnHarness: **Settings → Community plugins** → disable Restricted mode → click **Refresh** → enable **Domain Pedagogy**.

---

## Packaging & Publishing to the Community Plugin Catalog

### 1. Build & Preflight the Release ZIP

```sh
npm run package
```

This builds `dist/` and writes `release/learnharness-domain-pedagogy-0.2.0.zip` with `dist/` contents at the ZIP root (no symlinks, no `node_modules/`, no `src/`, no `data/`, portable ASCII names, non-ZIP64).

Verify the archive locally before uploading:

```sh
unzip -l release/learnharness-domain-pedagogy-0.2.0.zip
unzip -t release/learnharness-domain-pedagogy-0.2.0.zip
```

Extract to a temporary folder and confirm the archived `manifest.json` (`apiVersion: 1`, `id`, `version`, `minAppVersion`) and all declared entries (`main.js`, `backend.cjs`, `styles.css`) are present and nonempty.

### 2. Publish on GitHub for Automatic Discovery

1. Push the repository to a **public, non-archived GitHub repository** dedicated to this plugin.
2. In the GitHub repository's **About** settings, add the repository topic **`learnharness-plugin`**.
3. Tag the release commit to match `manifest.json`'s `version` (`v0.2.0` or `0.2.0` — use one spelling consistently):
   ```sh
   git tag v0.2.0
   git push origin main --tags
   ```
4. Create a published GitHub **Release** (not a draft or prerelease) at tag `v0.2.0` and upload **exactly one ZIP asset**: `release/learnharness-domain-pedagogy-0.2.0.zip`.

---

## License

AGPL-3.0-only (see [LICENSE](LICENSE) and [THIRD-PARTY.md](THIRD-PARTY.md)).
