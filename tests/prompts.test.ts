import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  DOMAIN_PROFILES,
  FAMILIARITY_HINTS,
  TARGET_DEPTHS,
  type FolderContextConfig,
  type SessionPedagogyConfig,
} from "../src/contract.ts";
import {
  assembleInstructionsForAgent,
  assemblePromptBundle,
  collectDedupedMaterialPaths,
} from "../src/prompts.ts";
import {
  extractAssumptionsRegimeBoxes,
  extractProbeRecommendation,
} from "../src/transcript.ts";

test("legacy default config without a folder preserves exact unmodified LearnHarness prompt assembly", () => {
  const bundle = assemblePromptBundle(DEFAULT_PEDAGOGY_CONFIG);
  assert.equal(bundle.isLegacyDefault, true);
  assert.equal(bundle.isLegacyPassthrough, true);
  assert.equal(bundle.prober, null);
  assert.equal(bundle.teacher, null);
  assert.equal(bundle.practice, null);

  // Explicit preview option still produces axiomatic instructions.
  const preview = assemblePromptBundle(DEFAULT_PEDAGOGY_CONFIG, { includeLegacyDefault: true });
  assert.equal(preview.isLegacyDefault, true);
  assert.match(preview.teacher ?? "", /Axiomatic \/ Deductive/);
  assert.match(preview.prober ?? "", /Material-Scoped Dependency DAG/);
  assert.match(preview.practice ?? "", /Axiomatic \/ Deductive/);
});

test("every domain profile produces distinct tailored instructions across prober, teacher, and practice", () => {
  for (const profile of DOMAIN_PROFILES) {
    const config: SessionPedagogyConfig = {
      primaryProfile: profile,
      targetDepth: profile === "axiomatic" ? "L5" : "L4",
      familiarityHint: "auto",
    };
    const bundle = assemblePromptBundle(config);
    assert.equal(bundle.isLegacyDefault, false);
    assert.equal(bundle.isLegacyPassthrough, false);
    assert.ok(bundle.prober && bundle.prober.length > 100, `prober missing for ${profile}`);
    assert.ok(bundle.teacher && bundle.teacher.length > 100, `teacher missing for ${profile}`);
    assert.ok(bundle.practice && bundle.practice.length > 100, `practice missing for ${profile}`);

    if (profile === "auto") {
      assert.match(bundle.prober, /Domain Pedagogy Recommendation: primaryProfile=/);
      assert.match(bundle.teacher, /probe_done/);
      assert.match(bundle.practice, /probe_done/);
    } else if (profile === "axiomatic") {
      assert.match(bundle.teacher, /unconditional truths/i);
      assert.match(bundle.practice, /counterexample/i);
    } else if (profile === "mechanistic") {
      assert.match(bundle.teacher, /structure-to-function/i);
      assert.match(bundle.teacher, /perturbation predictions/i);
      assert.match(bundle.teacher, /experimental-evidence discrimination/i);
      assert.match(bundle.practice, /perturbation predictions/i);
    } else if (profile === "applied-quant") {
      assert.match(bundle.teacher, /dimensional analysis/i);
      assert.match(bundle.teacher, /limiting cases/i);
      assert.match(bundle.teacher, /Excel.*RStudio.*Python|real-tool verification/i);
      assert.match(bundle.practice, /limiting-case/i);
    }
  }
});

test("model-conditional profile explicitly enforces all 5 mandatory rules in both teacher and practice", () => {
  const config: SessionPedagogyConfig = {
    primaryProfile: "model-conditional",
    targetDepth: "L4",
    familiarityHint: "auto",
  };
  const teacher = assembleInstructionsForAgent(config, "teacher")!;
  const practice = assembleInstructionsForAgent(config, "practice")!;

  for (const [label, text] of [
    ["teacher", teacher],
    ["practice", practice],
  ] as const) {
    assert.match(text, /Assumptions & Regime Box/i, `${label}: missing Assumptions & Regime Box`);
    assert.match(text, /model-conditional|regime-dependent|unconditional/i, `${label}: missing regime conditionality`);
    assert.match(text, /comparative statics/i, `${label}: missing comparative statics`);
    assert.match(text, /1st-order.*2nd-order/is, `${label}: missing 1st- and 2nd-order effects`);
    assert.match(text, /assumption-breaking traps/i, `${label}: missing assumption-breaking traps`);
    assert.match(text, /duration/i, `${label}: missing duration example`);
    assert.match(text, /CAPM/i, `${label}: missing CAPM example`);
    assert.match(text, /Black-Scholes/i, `${label}: missing Black-Scholes example`);
    assert.match(text, /Modigliani-Miller/i, `${label}: missing Modigliani-Miller example`);
    assert.match(text, /order-of-magnitude numerical calibration/i, `${label}: missing numerical calibration`);
    assert.match(text, /devil's-advocate oral-defense/i, `${label}: missing devil's-advocate oral-defense`);
  }
});

test("folder context injects course instructions, deduped attached paths with verified LearnHarness tools, syllabus progress, and preserves all 5 model-conditional rules", () => {
  const folder: FolderContextConfig = {
    folderId: "financial-risk",
    name: "Financial Risk Management",
    pedagogy: {
      primaryProfile: "model-conditional",
      secondaryProfile: "applied-quant",
      targetDepth: "L4",
      familiarityHint: "working",
    },
    instructions:
      "Follow Hull's notation for bond yields and volatility. Require numeric basis-point checks on every duration calculation.",
    attachedPaths: [
      "/courses/risk/syllabus.md",
      "/courses/risk/lectures/04-duration.pdf",
      "/courses/risk/problem-sets",
    ],
    syllabusChecklist: [
      {
        id: "t-tvm",
        title: "Time Value of Money & Yield Curves",
        attachedPaths: ["/courses/risk/lectures/01-yields.pdf"],
        status: "done",
      },
      {
        id: "m-fixed",
        title: "Fixed Income Risk",
        attachedPaths: [],
        status: "active",
      },
      {
        id: "t-duration",
        title: "Duration & Convexity",
        parentId: "m-fixed",
        attachedPaths: [
          "/courses/risk/lectures/04-duration.pdf", // duplicate with folder.attachedPaths!
          "/courses/risk/notes/convexity-traps.md", // unique active topic path!
        ],
        status: "active",
        notes: "Emphasize callable bond negative convexity and non-parallel curve twists.",
      },
      {
        id: "t-var",
        title: "VaR & Expected Shortfall",
        attachedPaths: ["/courses/risk/lectures/07-var-es.pdf"],
        status: "queued",
      },
    ],
    updatedAt: "2026-01-15T10:00:00.000Z",
  };

  // Deduplication combines folder paths + active syllabus item paths without duplicating 04-duration.pdf
  // and without mixing done/queued topic paths into the top attached list.
  assert.deepEqual(collectDedupedMaterialPaths(folder), [
    "/courses/risk/syllabus.md",
    "/courses/risk/lectures/04-duration.pdf",
    "/courses/risk/problem-sets",
    "/courses/risk/notes/convexity-traps.md",
  ]);

  const bundle = assemblePromptBundle(folder.pedagogy, { folderContext: folder });
  assert.equal(bundle.isLegacyPassthrough, false);

  for (const [agent, text] of [
    ["prober", bundle.prober!],
    ["teacher", bundle.teacher!],
    ["practice", bundle.practice!],
  ] as const) {
    // Folder header & custom course instructions
    assert.match(text, /### Folder Context: Financial Risk Management \(`financial-risk`\)/, agent);
    assert.match(text, /Follow Hull's notation for bond yields and volatility/, agent);

    // Deduped attached materials list (04-duration.pdf appears once inside Attached Course Materials)
    assert.match(text, /#### Attached Course Materials/, agent);
    assert.match(text, /- `\/courses\/risk\/syllabus\.md`/, agent);
    assert.match(text, /- `\/courses\/risk\/lectures\/04-duration\.pdf`/, agent);
    assert.match(text, /- `\/courses\/risk\/problem-sets`/, agent);
    assert.match(text, /- `\/courses\/risk\/notes\/convexity-traps\.md`/, agent);
    const materialsSection = text.slice(
      text.indexOf("#### Attached Course Materials"),
      text.indexOf("#### Syllabus Progress"),
    );
    const durationOccurrences = materialsSection.match(/04-duration\.pdf/g) ?? [];
    assert.equal(durationOccurrences.length, 1, `${agent}: duplicate path was not deduped`);

    // Exact verified LearnHarness v0.9.2 conversation-agent tool names only!
    assert.match(text, /`ls`, `find`, and `grep`/, `${agent}: missing ls/find/grep tool names`);
    assert.match(text, /Use `read`/, `${agent}: missing read tool name`);
    assert.match(text, /Use `pdf`/, `${agent}: missing pdf tool name`);
    assert.doesNotMatch(text, /pdf_reader|read_pdf/, `${agent}: must not cite non-existent tool names`);

    // Syllabus progress: active (with breadcrumb + notes), queued, and compact done count
    assert.match(text, /#### Syllabus Progress/, agent);
    assert.match(text, /Progress: 1\/4 done · 2 active · 1 queued\./, agent);
    assert.match(text, /\*\*Fixed Income Risk > Duration & Convexity\*\*/, agent);
    assert.match(text, /Emphasize callable bond negative convexity/, agent);
    assert.match(text, /Upcoming \(queued\) topics:/, agent);
    assert.match(text, /VaR & Expected Shortfall/, agent);
    assert.match(text, /\*\*Completed \(1\):\*\* Time Value of Money & Yield Curves\./, agent);
  }

  // All 5 mandatory model-conditional rules remain intact alongside Folder Context.
  for (const text of [bundle.teacher!, bundle.practice!]) {
    assert.match(text, /Assumptions & Regime Box/i);
    assert.match(text, /1st-order.*2nd-order/is);
    assert.match(text, /assumption-breaking traps/i);
    assert.match(text, /order-of-magnitude numerical calibration/i);
    assert.match(text, /devil's-advocate oral-defense/i);
  }

  // Even with axiomatic/L4/auto pedagogy, a bound folder emits non-blank Folder Context instructions!
  const axiomaticFolder: FolderContextConfig = {
    folderId: "real-analysis",
    name: "Real Analysis",
    pedagogy: DEFAULT_PEDAGOGY_CONFIG,
    instructions: "Use Rudin's metric-space definitions.",
    attachedPaths: ["/courses/analysis/notes.md"],
    syllabusChecklist: [],
    updatedAt: "2026-01-15T10:00:00.000Z",
  };
  const axiomaticBundle = assemblePromptBundle(DEFAULT_PEDAGOGY_CONFIG, {
    folderContext: axiomaticFolder,
  });
  assert.equal(axiomaticBundle.isLegacyDefault, true);
  assert.equal(axiomaticBundle.isLegacyPassthrough, false);
  assert.ok(axiomaticBundle.teacher && axiomaticBundle.teacher.includes("Real Analysis"));
  assert.ok(axiomaticBundle.prober && axiomaticBundle.prober.includes("/courses/analysis/notes.md"));
});

test("blended profiles (e.g. model-conditional + applied-quant at L4) combine primary frame with secondary check primitives", () => {
  const config: SessionPedagogyConfig = {
    primaryProfile: "model-conditional",
    secondaryProfile: "applied-quant",
    targetDepth: "L4",
    familiarityHint: "working",
  };
  const bundle = assemblePromptBundle(config);
  assert.match(bundle.prober!, /Secondary blend active: `applied-quant`/);
  assert.match(bundle.teacher!, /Primary Epistemology: Model-Conditional/);
  assert.match(bundle.teacher!, /Blending Rule/);
  assert.match(bundle.teacher!, /Secondary Check Primitives: Applied Quant/);
  assert.match(bundle.teacher!, /dimensional analysis/i);
  assert.match(bundle.teacher!, /limiting-case/i);
  assert.match(bundle.practice!, /Blending Rule/);
  assert.match(bundle.practice!, /Secondary Check Primitives: Applied Quant/);
});

test("every target depth (L2-L5) injects distinct depth scoping across agents", () => {
  const teacherPrompts = new Set<string>();
  const proberPrompts = new Set<string>();
  for (const depth of TARGET_DEPTHS) {
    const config: SessionPedagogyConfig = {
      primaryProfile: "model-conditional",
      targetDepth: depth,
      familiarityHint: "auto",
    };
    const bundle = assemblePromptBundle(config);
    assert.match(bundle.prober!, new RegExp(`Target depth \\(\`${depth}\``));
    assert.match(bundle.teacher!, new RegExp(`Target depth \\(\`${depth}\``));
    assert.match(bundle.practice!, new RegExp(`Target depth \\(\`${depth}\``));
    teacherPrompts.add(bundle.teacher!);
    proberPrompts.add(bundle.prober!);
  }
  assert.equal(teacherPrompts.size, 4);
  assert.equal(proberPrompts.size, 4);

  const l2Prober = assembleInstructionsForAgent(
    { primaryProfile: "axiomatic", targetDepth: "L2", familiarityHint: "auto" },
    "prober",
  )!;
  assert.match(l2Prober, /Skip formal epsilon-delta proofs/i);

  const l5Teacher = assembleInstructionsForAgent(
    { primaryProfile: "axiomatic", targetDepth: "L5", familiarityHint: "auto" },
    "teacher",
  )!;
  assert.match(l5Teacher, /adversarial oral-defense rigor/i);
});

test("every familiarity hint calibrates prober entry point and material-scoped dependency DAG", () => {
  for (const hint of FAMILIARITY_HINTS) {
    const config: SessionPedagogyConfig = {
      primaryProfile: "model-conditional",
      targetDepth: "L4",
      familiarityHint: hint,
    };
    const prober = assembleInstructionsForAgent(config, "prober")!;
    assert.match(prober, /Material-Scoped Dependency DAG/);
    assert.match(prober, new RegExp(`Familiarity entry \\(\`${hint}\``));
  }

  const blankProber = assembleInstructionsForAgent(
    { primaryProfile: "axiomatic", targetDepth: "L4", familiarityHint: "blank" },
    "prober",
  )!;
  assert.match(blankProber, /foundation bridges/i);

  const workingProber = assembleInstructionsForAgent(
    { primaryProfile: "axiomatic", targetDepth: "L4", familiarityHint: "working" },
    "prober",
  )!;
  assert.match(workingProber, /top-down prerequisite deduction/i);

  const polishProber = assembleInstructionsForAgent(
    { primaryProfile: "axiomatic", targetDepth: "L4", familiarityHint: "exam-polish" },
    "prober",
  )!;
  assert.match(polishProber, /top-down prerequisite deduction/i);
  assert.match(polishProber, /syllabus ceiling/i);
});

test("transcript parser extracts probe_done recommendation and live Assumptions & Regime Boxes", () => {
  const messages = [
    {
      id: "m1",
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_bad",
          name: "probe_done",
          arguments: {
            assessment: {
              strands: [{ strand: "s", assessment: "a" }],
              summary: "Domain Pedagogy Recommendation: primaryProfile=mechanistic, secondaryProfile=none",
            },
          },
        },
      ],
    },
    {
      id: "m1_err",
      role: "toolResult",
      toolCallId: "call_bad",
      isError: true,
    },
    {
      id: "m2",
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "call_ok",
          name: "probe_done",
          arguments: {
            assessment: {
              strands: [{ strand: "duration", assessment: "Knows linear approximation" }],
              summary:
                "Domain Pedagogy Recommendation: primaryProfile=model-conditional, secondaryProfile=applied-quant — Fixed-income risk requires regime assumptions and Excel/numeric verification.",
            },
          },
        },
      ],
    },
    {
      id: "m3",
      role: "assistant",
      content: [
        {
          type: "text",
          text: [
            "### Assumptions & Regime Box",
            "- Option-free fixed-rate bond (no embedded call/put).",
            "- Parallel yield curve shift $\\Delta y$ across maturities.",
            "- Frictionless rebalancing.",
            "",
            "### Derivation",
            "Now take the 2nd-order Taylor expansion of $P(y)$.",
          ].join("\n"),
        },
      ],
    },
  ];

  const rec = extractProbeRecommendation(messages);
  assert.deepEqual(rec, {
    primaryProfile: "model-conditional",
    secondaryProfile: "applied-quant",
    rationale: "Fixed-income risk requires regime assumptions and Excel/numeric verification.",
  });

  const bundle = assemblePromptBundle(
    { primaryProfile: "auto", targetDepth: "L4", familiarityHint: "working" },
    { inferredFromProbe: rec },
  );
  assert.match(bundle.teacher!, /Primary Epistemology: Model-Conditional/);
  assert.match(bundle.teacher!, /Secondary Check Primitives: Applied Quant/);
  assert.match(bundle.practice!, /Practice Domain Profile: Model-Conditional/);

  const boxes = extractAssumptionsRegimeBoxes(messages);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0]!.title, "Assumptions & Regime Box");
  assert.match(boxes[0]!.markdown, /Option-free fixed-rate bond/);
  assert.doesNotMatch(boxes[0]!.markdown, /Taylor expansion/);
});
