import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PEDAGOGY_CONFIG,
  DOMAIN_PROFILES,
  FAMILIARITY_HINTS,
  TARGET_DEPTHS,
  type SessionPedagogyConfig,
} from "../src/contract.ts";
import {
  assembleInstructionsForAgent,
  assemblePromptBundle,
} from "../src/prompts.ts";
import {
  extractAssumptionsRegimeBoxes,
  extractProbeRecommendation,
} from "../src/transcript.ts";

test("legacy default config preserves exact unmodified LearnHarness prompt assembly", () => {
  const bundle = assemblePromptBundle(DEFAULT_PEDAGOGY_CONFIG);
  assert.equal(bundle.isLegacyDefault, true);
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
    // (a) Assumptions & Regime Box before deriving any result
    assert.match(text, /Assumptions & Regime Box/i, `${label}: missing Assumptions & Regime Box`);
    assert.match(text, /model-conditional|regime-dependent|unconditional/i, `${label}: missing regime conditionality`);
    // (b) Comparative statics checks (1st- and 2nd-order effects)
    assert.match(text, /comparative statics/i, `${label}: missing comparative statics`);
    assert.match(text, /1st-order.*2nd-order/is, `${label}: missing 1st- and 2nd-order effects`);
    // (c) Assumption-breaking traps (duration / CAPM / Black-Scholes / Modigliani-Miller style)
    assert.match(text, /assumption-breaking traps/i, `${label}: missing assumption-breaking traps`);
    assert.match(text, /duration/i, `${label}: missing duration example`);
    assert.match(text, /CAPM/i, `${label}: missing CAPM example`);
    assert.match(text, /Black-Scholes/i, `${label}: missing Black-Scholes example`);
    assert.match(text, /Modigliani-Miller/i, `${label}: missing Modigliani-Miller example`);
    // (d) Order-of-magnitude numerical calibration
    assert.match(text, /order-of-magnitude numerical calibration/i, `${label}: missing numerical calibration`);
    // (e) Devil's-advocate oral-defense questioning
    assert.match(text, /devil's-advocate oral-defense/i, `${label}: missing devil's-advocate oral-defense`);
  }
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

  // Auto mode resolves to inferred model-conditional + applied-quant for teacher & practice!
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
