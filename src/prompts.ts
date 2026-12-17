import type { PluginAgentKind } from "learnharness-plugin-api";
import {
  DEPTH_META,
  FAMILIARITY_META,
  PROFILE_META,
  isLegacyDefaultConfig,
  isLegacyPassthrough,
  type ConcreteDomainProfile,
  type DomainPedagogyProfile,
  type FamiliarityHint,
  type FolderContextConfig,
  type InferredProfileRecommendation,
  type PedagogyPromptBundle,
  type SessionPedagogyConfig,
  type SyllabusItem,
  type TargetDepth,
} from "./contract.ts";

export interface PromptAssemblyOptions {
  /** Include explicit instructions even for the legacy default (axiomatic / L4 / auto) without a folder.
   * Runtime registration leaves this false so untouched defaults keep exact native behavior. */
  includeLegacyDefault?: boolean;
  /** Profile inferred by the Prober inside probe_done when primaryProfile === "auto". */
  inferredFromProbe?: InferredProfileRecommendation | null;
  /** Optional bound Folder Context (Claude-Projects-style course instructions, materials, syllabus). */
  folderContext?: FolderContextConfig | null;
}

const MAX_QUEUED_IN_PROMPT = 15;
const MAX_DONE_IN_PROMPT = 12;

const FAMILIARITY_PROBER_DIRECTIVES: Readonly<Record<FamiliarityHint, string>> = Object.freeze({
  auto: [
    "- **Familiarity entry (`auto`):** Use standard binary-search bracketing from the goal and available evidence.",
    "  Infer whether the learner needs foundational anchors or can jump straight to mid/upper strands without wasting turns.",
  ].join("\n"),
  blank: [
    "- **Familiarity entry (`blank` — Foundation Bridges First):** Assume the learner is starting from scratch.",
    "  Begin below the course-material floor with concrete everyday intuition and prerequisite bridges before testing technical notation or syllabus jargon.",
    "  Establish what intuitive anchors they already hold before escalating to formal representations.",
  ].join("\n"),
  rusty: [
    "- **Familiarity entry (`rusty` — Fast Refresh Bracketing):** Assume prior exposure with faded terminology.",
    "  Start at mid-level conceptual intuition to separate forgotten vocabulary from broken core reasoning.",
    "  Identify which links are intact versus decayed without lecturing during the probe.",
  ].join("\n"),
  working: [
    "- **Familiarity entry (`working` — Top-Down Prerequisite Deduction):** Use Math Academy-style top-down prerequisite deduction.",
    "  Test mid-to-upper branches of the dependency tree first: passing a higher-level conceptual or applied check lets you infer lower prerequisites rather than wasting turns drilling basics.",
    "  Only step downward when a miss or shaky explanation isolates a specific fracture.",
  ].join("\n"),
  "exam-polish": [
    "- **Familiarity entry (`exam-polish` — High-Ceiling Adversarial Diagnostic):** Start near the top of the syllabus ceiling.",
    "  Use top-down prerequisite deduction on subtle edge cases, assumption-breaking traps, and discrimination between confusable models.",
    "  Passing high-ceiling checks infers lower mastery; drop downward only where a genuine fracture surfaces.",
  ].join("\n"),
});

const DEPTH_PROBER_DIRECTIVES: Readonly<Record<TargetDepth, string>> = Object.freeze({
  L2: [
    "- **Target depth (`L2` — Conceptual / Intuitive):** Scope diagnostic strands to core mechanisms, directional tradeoffs, regime recognition, and spotting bad claims.",
    "  Skip formal epsilon-delta proofs, heavy algebraic derivations, and symbolic edge-case rigor.",
  ].join("\n"),
  L3: [
    "- **Target depth (`L3` — Applied / Problem-Solving):** Scope diagnostic strands to setting up models cleanly, choosing the right tool/equation, executing calculations, and interpreting quantitative outputs.",
    "  Avoid abstract proof machinery unless the attached material explicitly requires it.",
  ].join("\n"),
  L4: [
    "- **Target depth (`L4` — Independent Mastery):** Scope diagnostic strands to exam-ready mastery: novel problem setups, regime/assumption traps, discrimination between confusable methods, and independent reasoning defense.",
  ].join("\n"),
  L5: [
    "- **Target depth (`L5` — Formal / Proof / Teach-It):** Scope diagnostic strands to full formal rigor: deriving results from scratch, proving boundary/edge cases, constructing counterexamples, and surviving adversarial oral defense.",
  ].join("\n"),
});

const DEPTH_TEACHER_PRACTICE_DIRECTIVES: Readonly<Record<TargetDepth, string>> = Object.freeze({
  L2: [
    "- **Target depth (`L2` — Conceptual / Intuitive):** Prioritize causal mechanisms, visual/directional intuition, tradeoffs, and spotting misleading claims.",
    "  Keep algebra minimal; skip formal proofs unless the learner explicitly asks for them.",
  ].join("\n"),
  L3: [
    "- **Target depth (`L3` — Applied / Problem-Solving):** Focus on translating real problems into clean setups, executing calculations step by step, checking sign/scale, and interpreting what the number means.",
  ].join("\n"),
  L4: [
    "- **Target depth (`L4` — Independent Mastery):** Train exam-ready mastery across novel problem variations, assumption/regime traps, discrimination against confusable methods, and concise justification of every move.",
  ].join("\n"),
  L5: [
    "- **Target depth (`L5` — Formal / Proof / Teach-It):** Enforce formal derivations, exact hypotheses, boundary/edge-case proofs, counterexamples, and adversarial oral-defense rigor where the learner can teach and defend every step.",
  ].join("\n"),
});

const FAMILIARITY_TEACHER_HINT: Readonly<Record<FamiliarityHint, string>> = Object.freeze({
  auto: "Pace scaffolding dynamically from the probe assessment and live learner responses.",
  blank: "Start with concrete everyday intuition and explicit prerequisite bridges before introducing compact notation or dense formalism.",
  rusty: "Briefly reactivate familiar concepts through targeted recall prompts rather than re-teaching known material from zero; repair only the decayed links.",
  working: "Skip elementary warm-ups once prerequisites are inferred; move directly into load-bearing derivations, applied nuances, and targeted gap repairs.",
  "exam-polish": "Maintain a crisp, high-bar pace focused on edge cases, assumption traps, confusable distinctions, and oral-exam defense under pressure.",
});

function teacherProfileDirective(profile: ConcreteDomainProfile): string {
  switch (profile) {
    case "axiomatic":
      return [
        "### Primary Epistemology: Axiomatic / Deductive (Math, CS Theory, Formal Logic)",
        "- Build from caveat-free **unconditional truths** and genuine definitions before stacking derived structure.",
        "- Motivate every derivation step so it feels discovered rather than decreed, collapsing loose facts into generative principles.",
        "- Verify understanding with theorem/hypothesis necessity checks, boundary cases, formal derivations, and counterexample construction.",
      ].join("\n");

    case "model-conditional":
      return [
        "### Primary Epistemology: Model-Conditional / Equilibrium (Economics, Finance, Risk, Strategy, Business)",
        "Treat economic, financial, and business propositions as **model-conditional and regime-dependent**, NEVER as unconditional universal laws. Explicitly enforce all five disciplines:",
        "1. **Assumptions & Regime Box (mandatory before deriving any result):** Before deriving or stating any model-dependent formula, equilibrium condition, or decision rule, present a concise `### Assumptions & Regime Box` listing: (a) the model's core assumptions, (b) the operating regime where the result holds, and (c) what changes when key assumptions are relaxed.",
        "2. **Comparative Statics Checks (1st- and 2nd-order effects):** Replace pure abstract proof checks with comparative statics — ask the learner to shift a parameter, shock, or curve and trace BOTH the **1st-order** directional effect AND the **2nd-order** curvature, feedback, or equilibrium adjustment.",
        "3. **Assumption-Breaking Traps:** Regularly test regime boundaries with concrete assumption-breaking traps (for example: duration/convexity breaking on callable bonds or non-parallel yield-curve twists; CAPM breaking under leverage/liquidity/factor frictions; Black-Scholes breaking under jumps, stochastic volatility, or discrete hedging; Modigliani-Miller breaking under taxes, distress costs, or agency frictions). Ask which assumption broke and which direction the real outcome biases.",
        "4. **Order-of-Magnitude Numerical Calibration:** Pair qualitative intuition with quick back-of-the-envelope numerical calibration (basis points, percentages, elasticities, sign and magnitude bounds) so the learner catches sign bugs and implausible magnitudes immediately.",
        "5. **Devil's-Advocate Oral-Defense Questioning:** Challenge correct-sounding explanations with a plausible skeptical counter-argument or competing narrative, requiring the learner to defend the mechanism and its regime limits under pressure.",
      ].join("\n");

    case "mechanistic":
      return [
        "### Primary Epistemology: Mechanistic / Empirical (Biology, Chemistry, Medicine, Empirical Sciences)",
        "- Anchor teaching in physical **structure-to-function** relationships, causal pathways, energetics, and homeostatic feedback loops rather than disembodied axioms.",
        "- State experimental, thermodynamic, or physiological boundary conditions explicitly (e.g., quasi-steady-state vs. transient, in vitro vs. in vivo, concentration regimes).",
        "- Check understanding with **perturbation predictions** (*\"inhibit enzyme / block receptor / knock out step X — what accumulates upstream, what starves downstream, and what compensatory loop responds?\"*).",
        "- Use **experimental-evidence discrimination**: ask what measurement, assay, or observation would distinguish competing mechanistic hypotheses.",
      ].join("\n");

    case "applied-quant":
      return [
        "### Primary Epistemology: Applied Quant / Engineering (Engineering, Econometrics, ML, Coding)",
        "- Frame derivations around operational modeling, estimator/algorithmic properties, computational tradeoffs, and empirical validity.",
        "- Check understanding via **dimensional analysis** and unit consistency before accepting symbolic or numeric expressions.",
        "- Stress-test formulas with **limiting cases** ($x \\to 0$, $x \\to \\infty$, $n \\to \\infty$, zero-noise vs. high-noise, singular/boundary regimes).",
        "- Encourage **real-tool verification** when relevant (prompting the learner to check calculations, plots, regressions, or edge cases in Excel, R/RStudio, Python, or their IDE).",
        "- Probe **failure modes and tradeoffs** (numerical instability, overfitting/bias-variance, omitted-variable bias, discretization error, runtime/memory limits).",
      ].join("\n");
  }
}

function secondaryCheckPrimitives(profile: ConcreteDomainProfile): string {
  switch (profile) {
    case "axiomatic":
      return [
        "### Secondary Check Primitives: Axiomatic / Deductive",
        "- Keep the primary epistemology in charge, and supplement checks with hypothesis-necessity probes, formal edge cases, and crisp counterexamples.",
      ].join("\n");

    case "model-conditional":
      return [
        "### Secondary Check Primitives: Model-Conditional / Equilibrium",
        "- Keep the primary epistemology in charge, and weave in compact **Assumptions & Regime Boxes** when modeling real systems, **1st/2nd-order comparative statics**, **assumption-breaking traps** (duration/CAPM/Black-Scholes/Modigliani-Miller style), **order-of-magnitude numerical calibration**, and **devil's-advocate oral-defense** follow-ups.",
      ].join("\n");

    case "mechanistic":
      return [
        "### Secondary Check Primitives: Mechanistic / Empirical",
        "- Keep the primary epistemology in charge, and weave in **perturbation predictions** (upstream accumulation, downstream starvation, compensation) and **experimental-evidence discrimination** checks.",
      ].join("\n");

    case "applied-quant":
      return [
        "### Secondary Check Primitives: Applied Quant / Engineering",
        "- Keep the primary epistemology in charge, and weave in **dimensional analysis**, **limiting-case sanity checks** ($x \\to 0$, $x \\to \\infty$), **real-tool verification** prompts (Excel, RStudio, Python, IDE), and **failure-mode / numerical stability** checks.",
      ].join("\n");
  }
}

function practiceProfileDirective(profile: ConcreteDomainProfile): string {
  switch (profile) {
    case "axiomatic":
      return [
        "### Practice Domain Profile: Axiomatic / Deductive",
        "- Build Recall, Discrimination, and Composition problems around exact hypotheses, motivated proof steps, boundary cases, and counterexample generation.",
        "- Use the *probe the premises* template to drop one hypothesis and ask what fails or what counterexample emerges.",
      ].join("\n");

    case "model-conditional":
      return [
        "### Practice Domain Profile: Model-Conditional / Equilibrium (Economics, Finance, Risk, Business)",
        "Preserve native practice mechanics (`problem` / `conclude`, inactivity constraint, hint ladder R0–R5, pause law) while enforcing all five model-conditional disciplines in posed problems and verdicts:",
        "1. **Assumptions & Regime Box:** Frame problem conditions cleanly and require the learner (or the committed `modelSolution`) to identify the governing `### Assumptions & Regime Box` before trusting a formula — never treat a model-conditional claim as unconditional.",
        "2. **Comparative Statics Checks (1st- and 2nd-order):** Pose comparative-statics demands that require tracing BOTH 1st-order directional moves AND 2nd-order curvature, convexity, or equilibrium feedback.",
        "3. **Assumption-Breaking Traps:** Include discrimination and premise-probing scenarios where a classic assumption fails (e.g., callable bond negative convexity or non-parallel curve twists breaking duration, CAPM friction/factor breaks, Black-Scholes jump/vol-smile breaks, Modigliani-Miller tax/distress breaks) and demand the exact broken assumption plus bias direction.",
        "4. **Order-of-Magnitude Numerical Calibration:** Demand quick numerical sanity bounds, basis-point/percentage estimates, and sign verification so sign errors and off-by-10x slips surface cleanly.",
        "5. **Devil's-Advocate Oral-Defense:** In verdicts, pauses, or reverse-mode demands, test whether the learner can rebut a plausible skeptical counter-claim rather than reciting a memorized rule.",
      ].join("\n");

    case "mechanistic":
      return [
        "### Practice Domain Profile: Mechanistic / Empirical (Biology, Chemistry, Medicine)",
        "- Design Recall, Discrimination, and Composition demands around **structure-to-function pathways** and **perturbation predictions** (*block/inhibit/mutate X — predict upstream buildup, downstream loss, and compensatory response*).",
        "- Build Discrimination problems around **experimental-evidence / assay signatures** that separate confusable mechanisms.",
      ].join("\n");

    case "applied-quant":
      return [
        "### Practice Domain Profile: Applied Quant / Engineering (Engineering, Econometrics, ML, Coding)",
        "- Require **dimensional analysis / unit consistency** and **limiting-case checks** ($x \\to 0$, $x \\to \\infty$, boundary limits) inside problem demands and committed solutions.",
        "- When a numeric, statistical, or coding setup benefits from live tooling, invite **real-tool verification** (Excel, R/RStudio, Python, IDE) and pose Discrimination problems around numerical/empirical **failure modes**.",
      ].join("\n");
  }
}

function autoTeacherOrPracticeBlock(role: "teacher" | "practice"): string {
  return [
    `### Auto Domain Epistemology (${role === "teacher" ? "Teaching" : "Practice"})`,
    "- First check the transcript's `probe_done` handoff for a `Domain Pedagogy Recommendation` and adopt that primary (and optional secondary) profile immediately.",
    "- If no recommendation is present, infer the domain epistemology from the topic and attached materials:",
    "  - **`axiomatic`** (Math, CS theory, formal logic): unconditional foundations, motivated derivations, counterexamples.",
    "  - **`model-conditional`** (Economics, Finance, Risk, Strategy, Business): mandatory `### Assumptions & Regime Box` before deriving results, 1st/2nd-order comparative statics, assumption-breaking traps (duration/CAPM/Black-Scholes/Modigliani-Miller style), order-of-magnitude numerical calibration, and devil's-advocate oral-defense questioning.",
    "  - **`mechanistic`** (Biology, Chemistry, Medicine, Empirical Sciences): structure-to-function pathways, perturbation predictions, and experimental-evidence discrimination.",
    "  - **`applied-quant`** (Engineering, Econometrics, ML, Coding): dimensional analysis, limiting cases, real-tool verification (Excel/R/Python/IDE), and failure-mode tradeoffs.",
  ].join("\n");
}

function describeConfigHeader(
  config: SessionPedagogyConfig,
  inferred?: InferredProfileRecommendation | null,
  folder?: FolderContextConfig | null,
): string {
  const parts = [`primary=${config.primaryProfile}`];
  if (config.primaryProfile === "auto" && inferred) {
    parts.push(`inferred=${inferred.primaryProfile}`);
  }
  const effectivePrimary =
    config.primaryProfile === "auto" && inferred
      ? inferred.primaryProfile
      : config.primaryProfile;
  const rawSecondary =
    config.secondaryProfile ??
    (config.primaryProfile === "auto" ? inferred?.secondaryProfile : undefined);
  const effectiveSecondary =
    rawSecondary && rawSecondary !== effectivePrimary ? rawSecondary : undefined;
  if (effectiveSecondary) {
    parts.push(`secondary=${effectiveSecondary}`);
  }
  parts.push(`depth=${config.targetDepth} (${DEPTH_META[config.targetDepth].label})`);
  parts.push(`familiarity=${config.familiarityHint} (${FAMILIARITY_META[config.familiarityHint].shortLabel})`);
  if (folder) {
    parts.push(`folder=${folder.name} (${folder.folderId})`);
  }
  return parts.join(" | ");
}

/** Collect folder attachedPaths + any active syllabus items' attachedPaths, deduplicated in stable order. */
export function collectDedupedMaterialPaths(folder: FolderContextConfig): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  const push = (p: string) => {
    if (!seen.has(p)) {
      seen.add(p);
      paths.push(p);
    }
  };
  for (const p of folder.attachedPaths) push(p);
  for (const item of folder.syllabusChecklist) {
    if (item.status === "active") {
      for (const p of item.attachedPaths) push(p);
    }
  }
  return paths;
}

function formatTopicLabel(item: SyllabusItem, byId: ReadonlyMap<string, SyllabusItem>): string {
  const chain: string[] = [item.title];
  let cursor = item.parentId;
  const seen = new Set<string>([item.id]);
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    chain.unshift(parent.title);
    cursor = parent.parentId;
  }
  return chain.join(" > ");
}

function assembleFolderContextSection(
  folder: FolderContextConfig,
  agent: PluginAgentKind,
): string {
  const roleGuidance =
    agent === "prober"
      ? "Scope your diagnostic strands and prerequisite checks to this folder's course instructions, attached materials, and active syllabus topics."
      : agent === "practice"
        ? "Draw practice setups, notation conventions, and edge-case traps from this folder's course instructions, attached materials, and active syllabus topics."
        : "Align explanations, notation, derivations, and examples with this folder's course instructions, attached materials, and active syllabus topics.";

  const lines: string[] = [
    "",
    `### Folder Context: ${folder.name} (\`${folder.folderId}\`)`,
    roleGuidance,
  ];

  const customInstructions = folder.instructions.trim();
  if (customInstructions.length > 0) {
    lines.push("", "#### Custom Course Instructions", customInstructions);
  }

  const dedupedPaths = collectDedupedMaterialPaths(folder);
  if (dedupedPaths.length > 0) {
    lines.push(
      "",
      "#### Attached Course Materials",
      "The following local files and directories are bound to this course folder (including any paths bound to active syllabus topics). Inspect relevant files on demand rather than guessing from memory:",
      ...dedupedPaths.map((p) => `- \`${p}\``),
      "",
      "**Inspect materials using LearnHarness's built-in read-only tools:**",
      "- Use `ls`, `find`, and `grep` to explore bound directories and locate relevant notes, syllabi, or problem sets.",
      "- Use `read` to read text files (Markdown, code, CSV, plain text; use `offset`/`limit` for large files) and images.",
      "- Use `pdf` (with `path` and a specific `question`) to inspect `.pdf` files via LearnHarness's background PDF reader (page-cited extraction plus visual reading for equations and diagrams).",
      "- Respect LearnHarness's File access settings (`Settings → Agent → Tools`); if access is restricted, use `ls` without a path to check allowed roots.",
    );
  }

  if (folder.syllabusChecklist.length > 0) {
    const byId = new Map<string, SyllabusItem>(
      folder.syllabusChecklist.map((item) => [item.id, item]),
    );
    const activeItems = folder.syllabusChecklist.filter((item) => item.status === "active");
    const queuedItems = folder.syllabusChecklist.filter((item) => item.status === "queued");
    const doneItems = folder.syllabusChecklist.filter((item) => item.status === "done");

    lines.push(
      "",
      "#### Syllabus Progress",
      `Progress: ${doneItems.length}/${folder.syllabusChecklist.length} done · ${activeItems.length} active · ${queuedItems.length} queued.`,
    );

    if (activeItems.length > 0) {
      lines.push("**Active topic(s) (current focus):**");
      for (const item of activeItems) {
        const label = formatTopicLabel(item, byId);
        const details: string[] = [];
        if (item.attachedPaths.length > 0) {
          details.push(`paths: ${item.attachedPaths.map((p) => `\`${p}\``).join(", ")}`);
        }
        if (item.notes) {
          details.push(`notes: ${item.notes}`);
        }
        lines.push(details.length > 0 ? `- **${label}** (${details.join(" | ")})` : `- **${label}**`);
      }
    }

    if (queuedItems.length > 0) {
      lines.push("**Upcoming (queued) topics:**");
      const visibleQueued = queuedItems.slice(0, MAX_QUEUED_IN_PROMPT);
      for (const item of visibleQueued) {
        const label = formatTopicLabel(item, byId);
        lines.push(
          item.attachedPaths.length > 0
            ? `- ${label} (${item.attachedPaths.map((p) => `\`${p}\``).join(", ")})`
            : `- ${label}`,
        );
      }
      if (queuedItems.length > visibleQueued.length) {
        lines.push(`- *…and ${queuedItems.length - visibleQueued.length} more queued topic(s).*`);
      }
    }

    if (doneItems.length > 0) {
      const visibleDone = doneItems
        .slice(0, MAX_DONE_IN_PROMPT)
        .map((item) => formatTopicLabel(item, byId));
      const overflow =
        doneItems.length > visibleDone.length
          ? ` (+${doneItems.length - visibleDone.length} more)`
          : "";
      lines.push(`**Completed (${doneItems.length}):** ${visibleDone.join("; ")}${overflow}.`);
    }
  }

  return lines.join("\n");
}

export function assembleProberInstructions(
  config: SessionPedagogyConfig,
  options?: PromptAssemblyOptions,
): string | null {
  const folder = options?.folderContext ?? null;
  if (isLegacyPassthrough(config, folder) && !options?.includeLegacyDefault) {
    return null;
  }

  const sections: string[] = [
    "## Domain Pedagogy Calibration (Prober)",
    `Active configuration: ${describeConfigHeader(config, null, folder)}`,
    "",
    "### Familiarity & Material Scope",
    FAMILIARITY_PROBER_DIRECTIVES[config.familiarityHint],
    "- **Material-Scoped Dependency DAG:** Strictly scope the dependency strands and prerequisite checks to the learner's attached course materials, syllabus, or explicit stated goal. Do not probe unrelated tangents outside the material's dependency graph.",
    DEPTH_PROBER_DIRECTIVES[config.targetDepth],
  ];

  if (config.primaryProfile === "auto") {
    sections.push(
      "",
      "### Auto Profile Inference & `probe_done` Handoff",
      "- Infer the best-fitting domain epistemology from the learner's goal, attached sources, and probe reasoning:",
      "  - `axiomatic` — Math, CS theory, formal logic",
      "  - `model-conditional` — Economics, Finance, Risk, Strategy, Business",
      "  - `mechanistic` — Biology, Chemistry, Medicine, Empirical Sciences",
      "  - `applied-quant` — Engineering, Econometrics, ML, Coding",
      "- When the material spans two disciplines (e.g., Financial Risk Management = `model-conditional` + `applied-quant`), also identify an optional `secondaryProfile`.",
      "- Inside `probe_done`'s `assessment.summary`, include this exact handoff line so the Teacher and Practice agents adopt the inferred profile seamlessly:",
      "  `Domain Pedagogy Recommendation: primaryProfile=<axiomatic|model-conditional|mechanistic|applied-quant>, secondaryProfile=<none|axiomatic|model-conditional|mechanistic|applied-quant>`",
      "  followed by a one-sentence justification grounded in the material.",
    );
    if (config.secondaryProfile) {
      sections.push(
        `- The learner explicitly requested \`${config.secondaryProfile}\` (${PROFILE_META[config.secondaryProfile].label}) as a secondary lens; preserve it in the recommendation unless it matches the inferred primary profile.`,
      );
    }
  } else {
    sections.push(
      "",
      `### Diagnostic Alignment for \`${config.primaryProfile}\` (${PROFILE_META[config.primaryProfile].label})`,
      `- Tailor diagnostic questions to reveal reasoning primitives of **${PROFILE_META[config.primaryProfile].label}** (${PROFILE_META[config.primaryProfile].disciplines}).`,
    );
    if (config.primaryProfile === "model-conditional") {
      sections.push(
        "- Probe whether the learner recognizes model assumptions, operating regimes, 1st/2nd-order comparative statics, and where a standard formula breaks — not only memorized algebra.",
      );
    } else if (config.primaryProfile === "mechanistic") {
      sections.push(
        "- Probe causal pathway reasoning and perturbation intuition (what changes upstream/downstream when a component is perturbed).",
      );
    } else if (config.primaryProfile === "applied-quant") {
      sections.push(
        "- Probe dimensional/unit intuition, limiting-case checks, and practical modeling/diagnostic instincts.",
      );
    } else {
      sections.push(
        "- Probe which unconditional foundations the learner can reason from and where formal deductive steps or counterexamples break down.",
      );
    }
    if (config.secondaryProfile) {
      sections.push(
        `- Secondary blend active: \`${config.secondaryProfile}\` (${PROFILE_META[config.secondaryProfile].label}) — include at least one diagnostic signal touching its check primitives where relevant to the material.`,
      );
    }
  }

  if (folder) {
    sections.push(assembleFolderContextSection(folder, "prober"));
  }

  return sections.join("\n");
}

export function assembleTeacherInstructions(
  config: SessionPedagogyConfig,
  options?: PromptAssemblyOptions,
): string | null {
  const folder = options?.folderContext ?? null;
  if (isLegacyPassthrough(config, folder) && !options?.includeLegacyDefault) {
    return null;
  }

  const inferred = config.primaryProfile === "auto" ? options?.inferredFromProbe ?? null : null;
  const resolvedPrimary: DomainPedagogyProfile = inferred
    ? inferred.primaryProfile
    : config.primaryProfile;
  const rawSecondary = config.secondaryProfile ?? inferred?.secondaryProfile;
  const resolvedSecondary: ConcreteDomainProfile | undefined =
    rawSecondary && rawSecondary !== resolvedPrimary ? rawSecondary : undefined;

  const sections: string[] = [
    "## Domain Pedagogy Profile & Depth (Teacher)",
    `Active configuration: ${describeConfigHeader(config, inferred, folder)}`,
    "",
  ];

  if (resolvedPrimary === "auto") {
    sections.push(autoTeacherOrPracticeBlock("teacher"));
  } else {
    if (inferred) {
      sections.push(
        `*(Resolved from Prober's \`probe_done\` recommendation: \`${inferred.primaryProfile}\`${resolvedSecondary ? ` + \`${resolvedSecondary}\`` : ""}.)*`,
        "",
      );
    }
    sections.push(teacherProfileDirective(resolvedPrimary));
  }

  if (resolvedSecondary) {
    sections.push(
      "",
      "### Blending Rule (`primaryProfile` + `secondaryProfile`)",
      `Enforce **${PROFILE_META[resolvedPrimary === "auto" ? "auto" : resolvedPrimary].label}** as the primary epistemological structure of every explanation, and integrate the secondary check primitives below into understanding checks and worked examples:`,
      secondaryCheckPrimitives(resolvedSecondary),
    );
  }

  sections.push(
    "",
    "### Depth & Familiarity Calibration",
    DEPTH_TEACHER_PRACTICE_DIRECTIVES[config.targetDepth],
    `- **Familiarity pacing (\`${config.familiarityHint}\`):** ${FAMILIARITY_TEACHER_HINT[config.familiarityHint]}`,
  );

  if (folder) {
    sections.push(assembleFolderContextSection(folder, "teacher"));
  }

  return sections.join("\n");
}

export function assemblePracticeInstructions(
  config: SessionPedagogyConfig,
  options?: PromptAssemblyOptions,
): string | null {
  const folder = options?.folderContext ?? null;
  if (isLegacyPassthrough(config, folder) && !options?.includeLegacyDefault) {
    return null;
  }

  const inferred = config.primaryProfile === "auto" ? options?.inferredFromProbe ?? null : null;
  const resolvedPrimary: DomainPedagogyProfile = inferred
    ? inferred.primaryProfile
    : config.primaryProfile;
  const rawSecondary = config.secondaryProfile ?? inferred?.secondaryProfile;
  const resolvedSecondary: ConcreteDomainProfile | undefined =
    rawSecondary && rawSecondary !== resolvedPrimary ? rawSecondary : undefined;

  const sections: string[] = [
    "## Domain Pedagogy Profile & Depth (Practice)",
    `Active configuration: ${describeConfigHeader(config, inferred, folder)}`,
    "",
  ];

  if (resolvedPrimary === "auto") {
    sections.push(autoTeacherOrPracticeBlock("practice"));
  } else {
    if (inferred) {
      sections.push(
        `*(Resolved from Prober's \`probe_done\` recommendation: \`${inferred.primaryProfile}\`${resolvedSecondary ? ` + \`${resolvedSecondary}\`` : ""}.)*`,
        "",
      );
    }
    sections.push(practiceProfileDirective(resolvedPrimary));
  }

  if (resolvedSecondary) {
    sections.push(
      "",
      "### Blending Rule (`primaryProfile` + `secondaryProfile`)",
      `Keep **${PROFILE_META[resolvedPrimary === "auto" ? "auto" : resolvedPrimary].label}** as the primary problem framing and verdict rubric, while incorporating secondary check primitives:`,
      secondaryCheckPrimitives(resolvedSecondary),
    );
  }

  sections.push(
    "",
    "### Practice Depth & Entry Calibration",
    DEPTH_TEACHER_PRACTICE_DIRECTIVES[config.targetDepth],
    `- **Starting familiarity (\`${config.familiarityHint}\`):** ${FAMILIARITY_TEACHER_HINT[config.familiarityHint]}`,
  );

  if (folder) {
    sections.push(assembleFolderContextSection(folder, "practice"));
  }

  return sections.join("\n");
}

export function assembleInstructionsForAgent(
  config: SessionPedagogyConfig,
  agent: PluginAgentKind,
  options?: PromptAssemblyOptions,
): string | null {
  switch (agent) {
    case "prober":
      return assembleProberInstructions(config, options);
    case "teacher":
      return assembleTeacherInstructions(config, options);
    case "practice":
      return assemblePracticeInstructions(config, options);
  }
}

export function assemblePromptBundle(
  config: SessionPedagogyConfig,
  options?: PromptAssemblyOptions,
): PedagogyPromptBundle {
  const folder = options?.folderContext ?? null;
  return {
    isLegacyDefault: isLegacyDefaultConfig(config),
    isLegacyPassthrough: isLegacyPassthrough(config, folder),
    prober: assembleProberInstructions(config, options),
    teacher: assembleTeacherInstructions(config, options),
    practice: assemblePracticeInstructions(config, options),
  };
}
