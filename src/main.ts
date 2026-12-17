import type {
  PluginAgentKind,
  PluginBadgeProps,
  PluginButtonProps,
  PluginFocusableWidgetHandle,
  PluginFrontendContext,
  PluginMarkdownProps,
  PluginSelectOption,
  PluginSelectProps,
  PluginSettingsSchema,
  PluginSidePanelContext,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
  CONCRETE_PROFILES,
  DEFAULT_PEDAGOGY_CONFIG,
  DEPTH_META,
  DOMAIN_PROFILES,
  FAMILIARITY_HINTS,
  FAMILIARITY_META,
  PROFILE_META,
  TARGET_DEPTHS,
  cloneConfig,
  formatCompactPillLabel,
  isLegacyDefaultConfig,
  resolveSessionConfig,
  type AssumptionsRegimeEntry,
  type ConcreteDomainProfile,
  type DomainPedagogyProfile,
  type FamiliarityHint,
  type InferredProfileRecommendation,
  type PedagogyPromptBundle,
  type PluginStateSnapshot,
  type SessionPedagogyConfig,
  type SessionPedagogySnapshot,
  type TargetDepth,
} from "./contract.ts";
import { assemblePromptBundle } from "./prompts.ts";
import { extractAssumptionsRegimeBoxes, extractProbeRecommendation } from "./transcript.ts";

const SESSIONS = ["teaching", "practice"] as const;

// Lucide compass icon (ISC; see THIRD-PARTY.md), matching manifest.json.
const COMPASS_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/><circle cx="12" cy="12" r="10"/></svg>';

const AGENT_OPTIONS: readonly PluginSelectOption[] = [
  { value: "teacher", label: "Teacher" },
  { value: "prober", label: "Prober" },
  { value: "practice", label: "Practice" },
];

function profileOptions(): PluginSelectOption[] {
  return DOMAIN_PROFILES.map((id) => ({ value: id, label: PROFILE_META[id].label }));
}

function secondaryOptions(primary: DomainPedagogyProfile): PluginSelectOption[] {
  const options: PluginSelectOption[] = [{ value: "none", label: "None (single epistemology)" }];
  for (const id of CONCRETE_PROFILES) {
    if (id === primary) continue;
    options.push({ value: id, label: PROFILE_META[id].label });
  }
  return options;
}

function depthOptions(): PluginSelectOption[] {
  return TARGET_DEPTHS.map((id) => ({ value: id, label: id }));
}

function depthDropdownOptions(): { value: string; label: string }[] {
  return TARGET_DEPTHS.map((id) => ({ value: id, label: DEPTH_META[id].label }));
}

function familiarityOptions(): PluginSelectOption[] {
  return FAMILIARITY_HINTS.map((id) => ({ value: id, label: FAMILIARITY_META[id].label }));
}

function effectiveVisualProfile(
  config: SessionPedagogyConfig,
  inferred?: InferredProfileRecommendation | null,
): DomainPedagogyProfile {
  return config.primaryProfile === "auto" && inferred
    ? inferred.primaryProfile
    : config.primaryProfile;
}

function previewMarkdownFor(
  bundle: PedagogyPromptBundle,
  agent: PluginAgentKind,
): string {
  const text = bundle[agent];
  if (text) return text;
  return [
    "**Legacy passthrough active (`axiomatic` · `L4` · `auto` familiarity).**",
    "",
    "No extra system instructions are injected for this agent, so LearnHarness runs with its unmodified built-in prompt.",
    "Select a domain profile, secondary blend, target depth other than `L4`, or starting familiarity hint to inject tailored pedagogy rules.",
  ].join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  let state: PluginStateSnapshot = {
    version: 1,
    revision: 0,
    defaults: cloneConfig(DEFAULT_PEDAGOGY_CONFIG),
    sessions: {},
    activeSessionId: null,
  };
  let disposed = false;
  let resyncChain: Promise<void> = Promise.resolve();

  const stateListeners = new Set<() => void>();
  const transcriptListeners = new Set<(sessionId: string) => void>();
  const subscriptions: (() => void)[] = [];

  function notifyStateListeners(): void {
    for (const listener of [...stateListeners]) {
      try {
        listener();
      } catch {
        // Isolate listener failures across mounts.
      }
    }
  }

  function applyState(next: PluginStateSnapshot): void {
    if (disposed || ctx.signal.aborted) return;
    if (next.revision < state.revision) return;
    state = next;
    notifyStateListeners();
  }

  function refreshState(): Promise<void> {
    const task = resyncChain
      .catch(() => {})
      .then(async () => {
        if (disposed || ctx.signal.aborted) return;
        const fresh = await ctx.call<PluginStateSnapshot>("get-state");
        applyState(fresh);
      });
    resyncChain = task;
    return task;
  }

  // Dedicated Settings page: workspace defaults + live prompt preview + reset.
  const unregisterSettings = ctx.registerSettings((container, signal) => {
    if (signal.aborted) return;
    const doc = container.ownerDocument;
    const root = doc.createElement("div");
    root.className = "lh-dp-settings";

    const header = doc.createElement("div");
    header.className = "lh-dp-settings-head";
    const titleWrap = doc.createElement("div");
    titleWrap.className = "lh-dp-stack-xs";
    const heading = doc.createElement("h3");
    heading.className = "lh-dp-heading";
    heading.textContent = "Workspace Pedagogy Defaults";
    const subtitle = doc.createElement("p");
    subtitle.className = "lh-dp-muted";
    subtitle.textContent =
      "Applies to teaching and practice sessions without a per-session override. Untouched defaults (Axiomatic · L4 · Auto) keep LearnHarness's native prompt unchanged.";
    titleWrap.append(heading, subtitle);

    const statusBar = doc.createElement("div");
    statusBar.className = "lh-dp-row";
    const badgeSlot = doc.createElement("span");
    const resetSlot = doc.createElement("span");
    statusBar.append(badgeSlot, resetSlot);
    header.append(titleWrap, statusBar);

    const errorBanner = doc.createElement("p");
    errorBanner.className = "lh-dp-error";
    errorBanner.setAttribute("role", "alert");
    errorBanner.hidden = true;

    const rowsHost = doc.createElement("div");
    rowsHost.className = "lh-dp-card";

    const previewSection = doc.createElement("div");
    previewSection.className = "lh-dp-card lh-dp-stack-sm";
    const previewHead = doc.createElement("div");
    previewHead.className = "lh-dp-row-between";
    const previewTitle = doc.createElement("span");
    previewTitle.className = "lh-dp-section-label";
    previewTitle.textContent = "Effective Instruction Preview";
    const previewTabsSlot = doc.createElement("div");
    previewHead.append(previewTitle, previewTabsSlot);
    const previewBody = doc.createElement("div");
    previewBody.className = "lh-dp-preview-box";
    previewSection.append(previewHead, previewBody);

    root.append(header, errorBanner, rowsHost, previewSection);
    container.append(root);

    let previewAgent: PluginAgentKind = "teacher";
    let saving = false;

    const setError = (msg: string | null) => {
      errorBanner.hidden = !msg;
      errorBanner.textContent = msg ?? "";
    };

    const saveDefaults = async (patch: Partial<SessionPedagogyConfig>) => {
      saving = true;
      setError(null);
      render();
      try {
        const merged: SessionPedagogyConfig = {
          ...cloneConfig(state.defaults),
          ...patch,
        };
        if (merged.secondaryProfile === merged.primaryProfile) {
          delete merged.secondaryProfile;
        }
        const accepted = await ctx.call<PluginStateSnapshot>("set-defaults", { config: merged });
        applyState(accepted);
      } catch (error) {
        if (!signal.aborted) setError(errorMessage(error));
        throw error;
      } finally {
        saving = false;
        if (!signal.aborted) render();
      }
    };

    const buildSchema = (defaults: SessionPedagogyConfig): PluginSettingsSchema => ({
      rows: [
        {
          key: "primaryProfile",
          type: "dropdown",
          label: "Default domain profile",
          description: PROFILE_META[defaults.primaryProfile].summary,
          value: defaults.primaryProfile,
          disabled: saving,
          options: profileOptions().map(({ value, label }) => ({ value, label })),
          async onChange(value: string) {
            await saveDefaults({ primaryProfile: value as DomainPedagogyProfile });
          },
        },
        {
          key: "secondaryProfile",
          type: "dropdown",
          label: "Default secondary blend",
          description:
            "Optional secondary check primitives (e.g., Model-Conditional + Applied Quant for financial risk).",
          value: defaults.secondaryProfile ?? "none",
          disabled: saving,
          options: secondaryOptions(defaults.primaryProfile).map(({ value, label }) => ({
            value,
            label,
          })),
          async onChange(value: string) {
            await saveDefaults({
              secondaryProfile:
                value === "none" ? undefined : (value as ConcreteDomainProfile),
            });
          },
        },
        {
          key: "targetDepth",
          type: "dropdown",
          label: "Default target depth (L2–L5)",
          description: DEPTH_META[defaults.targetDepth].description,
          value: defaults.targetDepth,
          disabled: saving,
          options: depthDropdownOptions(),
          async onChange(value: string) {
            await saveDefaults({ targetDepth: value as TargetDepth });
          },
        },
        {
          key: "familiarityHint",
          type: "dropdown",
          label: "Default familiarity hint",
          description: FAMILIARITY_META[defaults.familiarityHint].description,
          value: defaults.familiarityHint,
          disabled: saving,
          options: familiarityOptions().map(({ value, label }) => ({ value, label })),
          async onChange(value: string) {
            await saveDefaults({ familiarityHint: value as FamiliarityHint });
          },
        },
      ],
    });

    const badgeHandle: PluginWidgetHandle<PluginBadgeProps> = ctx.ui.mountBadge(
      badgeSlot,
      { text: formatCompactPillLabel(state.defaults) },
      { signal },
    );

    const resetHandle: PluginWidgetHandle<PluginButtonProps> = ctx.ui.mountButton(
      resetSlot,
      {
        label: "Reset defaults",
        variant: "outline",
        size: "sm",
        disabled: isLegacyDefaultConfig(state.defaults),
        async onClick() {
          saving = true;
          setError(null);
          render();
          try {
            const accepted = await ctx.call<PluginStateSnapshot>("reset-defaults");
            applyState(accepted);
          } catch (error) {
            if (!signal.aborted) setError(errorMessage(error));
          } finally {
            saving = false;
            if (!signal.aborted) render();
          }
        },
      },
      { signal },
    );

    const rowsHandle = ctx.ui.mountSettingsRows(rowsHost, buildSchema(state.defaults), { signal });

    const previewTabsHandle = ctx.ui.mountSegmentedControl(
      previewTabsSlot,
      {
        label: "Preview agent target",
        value: previewAgent,
        options: AGENT_OPTIONS,
        onChange(value) {
          previewAgent = value as PluginAgentKind;
          render();
        },
      },
      { signal },
    );

    const previewMdHandle: PluginWidgetHandle<PluginMarkdownProps> = ctx.ui.mountMarkdown(
      previewBody,
      { text: previewMarkdownFor(assemblePromptBundle(state.defaults), previewAgent) },
      { signal },
    );

    function render(): void {
      if (signal.aborted) return;
      const defaults = state.defaults;
      const legacy = isLegacyDefaultConfig(defaults);
      badgeHandle.update(
        legacy
          ? { text: "Legacy default · passthrough", color: undefined }
          : {
              text: formatCompactPillLabel(defaults),
              color: PROFILE_META[defaults.primaryProfile].badgeColor,
            },
      );
      resetHandle.update({ disabled: saving || legacy });
      rowsHandle.update(buildSchema(defaults));
      previewTabsHandle.update({ value: previewAgent });
      const bundle = assemblePromptBundle(defaults);
      previewMdHandle.update({ text: previewMarkdownFor(bundle, previewAgent) });
    }

    render();
    stateListeners.add(render);

    return () => {
      stateListeners.delete(render);
      badgeHandle.dispose();
      resetHandle.dispose();
      rowsHandle.dispose();
      previewTabsHandle.dispose();
      previewMdHandle.dispose();
      root.remove();
    };
  });

  // Registered restorable Side Panel: per-session selector + live Assumptions & Regime Box.
  const sidePanel = ctx.registerSidePanel({
    id: "pedagogy",
    title: "Pedagogy",
    mount(container, context: PluginSidePanelContext) {
      const { signal } = context;
      if (signal.aborted) return;
      const doc = container.ownerDocument;
      const root = doc.createElement("div");
      root.className = "lh-dp-panel";
      container.append(root);

      if (context.surface !== "session") {
        const card = doc.createElement("div");
        card.className = "lh-dp-card lh-dp-stack-sm";
        const heading = doc.createElement("h3");
        heading.className = "lh-dp-heading";
        heading.textContent = "Domain Pedagogy";
        const note = doc.createElement("p");
        note.className = "lh-dp-muted";
        note.textContent =
          "Open any teaching or practice session to configure per-session pedagogy overrides and inspect live Assumptions & Regime Boxes.";
        const metaRow = doc.createElement("div");
        metaRow.className = "lh-dp-row";
        const badgeSlot = doc.createElement("span");
        const settingsSlot = doc.createElement("span");
        metaRow.append(badgeSlot, settingsSlot);
        card.append(heading, note, metaRow);
        root.append(card);

        const badge = ctx.ui.mountBadge(
          badgeSlot,
          { text: `Default: ${formatCompactPillLabel(state.defaults)}` },
          { signal },
        );
        const btn = ctx.ui.mountButton(
          settingsSlot,
          { label: "Workspace settings", variant: "outline", size: "sm", onClick: () => ctx.app.openSettings() },
          { signal },
        );
        const sync = () => {
          if (signal.aborted) return;
          const legacy = isLegacyDefaultConfig(state.defaults);
          badge.update({
            text: `Default: ${formatCompactPillLabel(state.defaults)}`,
            color: legacy ? undefined : PROFILE_META[state.defaults.primaryProfile].badgeColor,
          });
        };
        sync();
        stateListeners.add(sync);
        return () => {
          stateListeners.delete(sync);
          badge.dispose();
          btn.dispose();
          root.remove();
        };
      }

      const { sessionId, view } = context;
      const initialResolved = resolveSessionConfig(state, sessionId);
      let sessionData: SessionPedagogySnapshot = {
        sessionId,
        effective: initialResolved.config,
        hasOverride: initialResolved.hasOverride,
        defaults: cloneConfig(state.defaults),
        inferredFromProbe: extractProbeRecommendation(view.messages),
        isLegacyDefault: isLegacyDefaultConfig(initialResolved.config),
        previews: assemblePromptBundle(initialResolved.config, {
          inferredFromProbe: extractProbeRecommendation(view.messages),
        }),
        assumptions: extractAssumptionsRegimeBoxes(view.messages),
        revision: state.revision,
      };

      let saving = false;
      let previewExpanded = false;
      let previewAgent: PluginAgentKind =
        view.phase === "practice" ? "practice" : view.phase === "probe" ? "prober" : "teacher";

      // Header block
      const header = doc.createElement("div");
      header.className = "lh-dp-panel-head";
      const sessionTitle = doc.createElement("div");
      sessionTitle.className = "lh-dp-session-title";
      sessionTitle.textContent = view.title || "Active Session";
      const badgeStrip = doc.createElement("div");
      badgeStrip.className = "lh-dp-row";
      const profileBadgeSlot = doc.createElement("span");
      const scopeBadgeSlot = doc.createElement("span");
      const phaseBadgeSlot = doc.createElement("span");
      badgeStrip.append(profileBadgeSlot, scopeBadgeSlot, phaseBadgeSlot);
      header.append(sessionTitle, badgeStrip);

      const errorBanner = doc.createElement("p");
      errorBanner.className = "lh-dp-error";
      errorBanner.setAttribute("role", "alert");
      errorBanner.hidden = true;

      // Selector card
      const selectorCard = doc.createElement("section");
      selectorCard.className = "lh-dp-card lh-dp-stack-sm";

      const makeField = (labelText: string) => {
        const wrap = doc.createElement("div");
        wrap.className = "lh-dp-field";
        const label = doc.createElement("span");
        label.className = "lh-dp-field-label";
        label.textContent = labelText;
        const slot = doc.createElement("div");
        slot.className = "lh-dp-field-control";
        const hint = doc.createElement("p");
        hint.className = "lh-dp-field-hint";
        wrap.append(label, slot, hint);
        return { wrap, slot, hint };
      };

      const primaryField = makeField("Domain Profile");
      const secondaryField = makeField("Secondary Blend");
      const depthField = makeField("Target Depth (L2–L5)");
      const familiarityField = makeField("Familiarity Entry");

      const actionRow = doc.createElement("div");
      actionRow.className = "lh-dp-action-row";
      const clearOverrideSlot = doc.createElement("span");
      const applyInferredSlot = doc.createElement("span");
      const openSettingsSlot = doc.createElement("span");
      actionRow.append(clearOverrideSlot, applyInferredSlot, openSettingsSlot);

      selectorCard.append(
        primaryField.wrap,
        secondaryField.wrap,
        depthField.wrap,
        familiarityField.wrap,
        actionRow,
      );

      // Assumptions & Regime Box card
      const regimeCard = doc.createElement("section");
      regimeCard.className = "lh-dp-card lh-dp-regime-card lh-dp-stack-sm";
      const regimeHeader = doc.createElement("div");
      regimeHeader.className = "lh-dp-row-between";
      const regimeTitle = doc.createElement("span");
      regimeTitle.className = "lh-dp-section-label";
      regimeTitle.textContent = "Assumptions & Regime Box";
      const regimeMeta = doc.createElement("span");
      regimeMeta.className = "lh-dp-mono-muted";
      regimeHeader.append(regimeTitle, regimeMeta);

      const regimeLiveSlot = doc.createElement("div");
      regimeLiveSlot.className = "lh-dp-regime-live";

      const checklistHeading = doc.createElement("div");
      checklistHeading.className = "lh-dp-checklist-head";
      checklistHeading.textContent = "Active Epistemology Guardrails";
      const checklistEl = doc.createElement("ul");
      checklistEl.className = "lh-dp-checklist";

      regimeCard.append(regimeHeader, regimeLiveSlot, checklistHeading, checklistEl);

      // Active Instructions Summary disclosure
      const previewCard = doc.createElement("section");
      previewCard.className = "lh-dp-card";
      const disclosureSlot = doc.createElement("div");
      previewCard.append(disclosureSlot);

      root.append(header, errorBanner, selectorCard, regimeCard, previewCard);

      const setError = (msg: string | null) => {
        errorBanner.hidden = !msg;
        errorBanner.textContent = msg ?? "";
      };

      const profileBadge = ctx.ui.mountBadge(
        profileBadgeSlot,
        { text: formatCompactPillLabel(sessionData.effective, sessionData.inferredFromProbe) },
        { signal },
      );
      const scopeBadge = ctx.ui.mountBadge(
        scopeBadgeSlot,
        { text: sessionData.hasOverride ? "Session override" : "Workspace default" },
        { signal },
      );
      const phaseLabel =
        view.phase === "probe"
          ? "Phase: Probe"
          : view.phase === "practice"
            ? "Phase: Practice"
            : "Phase: Teach";
      const phaseBadge = ctx.ui.mountBadge(phaseBadgeSlot, { text: phaseLabel }, { signal });

      const saveSessionPatch = async (patch: Partial<SessionPedagogyConfig>) => {
        saving = true;
        setError(null);
        render();
        try {
          const nextConfig: SessionPedagogyConfig = {
            ...cloneConfig(sessionData.effective),
            ...patch,
          };
          if (nextConfig.secondaryProfile === nextConfig.primaryProfile) {
            delete nextConfig.secondaryProfile;
          }
          const accepted = await ctx.call<SessionPedagogySnapshot>("set-session-config", {
            sessionId,
            config: nextConfig,
          });
          if (!signal.aborted) {
            sessionData = accepted;
          }
        } catch (error) {
          if (!signal.aborted) setError(errorMessage(error));
        } finally {
          saving = false;
          if (!signal.aborted) render();
        }
      };

      const primarySelect: PluginFocusableWidgetHandle<PluginSelectProps> = ctx.ui.mountSelect(
        primaryField.slot,
        {
          label: "Domain profile",
          value: sessionData.effective.primaryProfile,
          options: profileOptions(),
          disabled: saving,
          onChange: (value) => saveSessionPatch({ primaryProfile: value as DomainPedagogyProfile }),
        },
        { signal },
      );

      const secondarySelect: PluginFocusableWidgetHandle<PluginSelectProps> = ctx.ui.mountSelect(
        secondaryField.slot,
        {
          label: "Secondary blend",
          value: sessionData.effective.secondaryProfile ?? "none",
          options: secondaryOptions(sessionData.effective.primaryProfile),
          disabled: saving,
          onChange: (value) =>
            saveSessionPatch({
              secondaryProfile:
                value === "none" ? undefined : (value as ConcreteDomainProfile),
            }),
        },
        { signal },
      );

      const depthControl: PluginFocusableWidgetHandle<PluginSelectProps> =
        ctx.ui.mountSegmentedControl(
          depthField.slot,
          {
            label: "Target depth",
            value: sessionData.effective.targetDepth,
            options: depthOptions(),
            disabled: saving,
            onChange: (value) => saveSessionPatch({ targetDepth: value as TargetDepth }),
          },
          { signal },
        );

      const familiaritySelect: PluginFocusableWidgetHandle<PluginSelectProps> = ctx.ui.mountSelect(
        familiarityField.slot,
        {
          label: "Familiarity hint",
          value: sessionData.effective.familiarityHint,
          options: familiarityOptions(),
          disabled: saving,
          onChange: (value) => saveSessionPatch({ familiarityHint: value as FamiliarityHint }),
        },
        { signal },
      );

      const clearOverrideBtn = ctx.ui.mountButton(
        clearOverrideSlot,
        {
          label: "Use workspace defaults",
          variant: "outline",
          size: "sm",
          disabled: !sessionData.hasOverride,
          async onClick() {
            saving = true;
            setError(null);
            render();
            try {
              const accepted = await ctx.call<SessionPedagogySnapshot>("clear-session-config", {
                sessionId,
              });
              if (!signal.aborted) sessionData = accepted;
            } catch (error) {
              if (!signal.aborted) setError(errorMessage(error));
            } finally {
              saving = false;
              if (!signal.aborted) render();
            }
          },
        },
        { signal },
      );

      const applyInferredBtn = ctx.ui.mountButton(
        applyInferredSlot,
        {
          label: "Pin inferred profile",
          variant: "secondary",
          size: "sm",
          disabled: true,
          async onClick() {
            const rec = sessionData.inferredFromProbe;
            if (!rec) return;
            await saveSessionPatch({
              primaryProfile: rec.primaryProfile,
              secondaryProfile: rec.secondaryProfile,
            });
          },
        },
        { signal },
      );

      const openSettingsBtn = ctx.ui.mountButton(
        openSettingsSlot,
        {
          label: "Defaults",
          variant: "ghost",
          size: "sm",
          onClick: () => ctx.app.openSettings(),
        },
        { signal },
      );

      let regimeMarkdownHandle: PluginWidgetHandle<PluginMarkdownProps> | undefined;
      let previewTabsInDisclosure: PluginWidgetHandle<PluginSelectProps> | undefined;
      let previewMdInDisclosure: PluginWidgetHandle<PluginMarkdownProps> | undefined;

      const mountPreviewContent = (body: HTMLElement, childSignal: AbortSignal) => {
        const wrap = body.ownerDocument.createElement("div");
        wrap.className = "lh-dp-stack-sm";
        const tabHost = body.ownerDocument.createElement("div");
        const mdHost = body.ownerDocument.createElement("div");
        mdHost.className = "lh-dp-preview-box";
        wrap.append(tabHost, mdHost);
        body.append(wrap);

        previewTabsInDisclosure = ctx.ui.mountSegmentedControl(
          tabHost,
          {
            label: "Active instruction agent",
            value: previewAgent,
            options: AGENT_OPTIONS,
            onChange(value) {
              previewAgent = value as PluginAgentKind;
              previewTabsInDisclosure?.update({ value: previewAgent });
              previewMdInDisclosure?.update({
                text: previewMarkdownFor(sessionData.previews, previewAgent),
              });
            },
          },
          { signal: childSignal },
        );
        previewMdInDisclosure = ctx.ui.mountMarkdown(
          mdHost,
          { text: previewMarkdownFor(sessionData.previews, previewAgent) },
          { signal: childSignal },
        );

        return () => {
          previewTabsInDisclosure?.dispose();
          previewTabsInDisclosure = undefined;
          previewMdInDisclosure?.dispose();
          previewMdInDisclosure = undefined;
          wrap.remove();
        };
      };

      const previewDisclosure = ctx.ui.mountDisclosure(
        disclosureSlot,
        {
          label: "Active Instruction Summary",
          expanded: previewExpanded,
          onChange(expanded) {
            previewExpanded = expanded;
            previewDisclosure.update({ expanded });
          },
          content: mountPreviewContent,
        },
        { signal },
      );

      function renderAssumptionsBox(entries: readonly AssumptionsRegimeEntry[]): void {
        regimeMarkdownHandle?.dispose();
        regimeMarkdownHandle = undefined;
        regimeLiveSlot.replaceChildren();

        if (entries.length === 0) {
          const empty = doc.createElement("p");
          empty.className = "lh-dp-muted";
          const visualProfile = effectiveVisualProfile(
            sessionData.effective,
            sessionData.inferredFromProbe,
          );
          empty.textContent =
            visualProfile === "model-conditional"
              ? "No Assumptions & Regime Box in this transcript yet. On the next Teacher turn, the tutor will state an explicit Assumptions & Regime Box before deriving any result."
              : "No explicit Assumptions & Regime Box detected in this transcript yet. Boxes emitted by the tutor appear here automatically.";
          regimeLiveSlot.append(empty);
          return;
        }

        const combined = entries
          .slice(0, 2)
          .map((entry) => `**${entry.title}**\n\n${entry.markdown}`)
          .join("\n\n---\n\n");
        regimeMarkdownHandle = ctx.ui.mountMarkdown(
          regimeLiveSlot,
          { text: combined },
          { signal },
        );
      }

      function render(): void {
        if (signal.aborted) return;
        const cfg = sessionData.effective;
        const inferred = sessionData.inferredFromProbe;
        const visualProfile = effectiveVisualProfile(cfg, inferred);
        const visualMeta = PROFILE_META[visualProfile];

        profileBadge.update({
          text: formatCompactPillLabel(cfg, inferred),
          color: sessionData.isLegacyDefault ? undefined : visualMeta.badgeColor,
        });
        scopeBadge.update({
          text: sessionData.hasOverride ? "Session override" : "Workspace default",
          color: sessionData.hasOverride ? "#d98a2b" : undefined,
        });

        primarySelect.update({
          value: cfg.primaryProfile,
          disabled: saving,
        });
        primaryField.hint.textContent =
          cfg.primaryProfile === "auto" && inferred
            ? `Inferred from probe_done: ${PROFILE_META[inferred.primaryProfile].label}${inferred.secondaryProfile ? ` + ${PROFILE_META[inferred.secondaryProfile].shortLabel}` : ""}.`
            : `${PROFILE_META[cfg.primaryProfile].disciplines}.`;

        secondarySelect.update({
          value: cfg.secondaryProfile ?? "none",
          options: secondaryOptions(cfg.primaryProfile),
          disabled: saving,
        });
        secondaryField.hint.textContent = cfg.secondaryProfile
          ? `Adds ${PROFILE_META[cfg.secondaryProfile].shortLabel} check primitives to the primary frame.`
          : "Optional second discipline lens.";

        depthControl.update({
          value: cfg.targetDepth,
          disabled: saving,
        });
        depthField.hint.textContent = DEPTH_META[cfg.targetDepth].description;

        familiaritySelect.update({
          value: cfg.familiarityHint,
          disabled: saving,
        });
        familiarityField.hint.textContent = FAMILIARITY_META[cfg.familiarityHint].description;

        clearOverrideSlot.hidden = !sessionData.hasOverride;
        clearOverrideBtn.update({ disabled: saving || !sessionData.hasOverride });

        const canPinInferred = cfg.primaryProfile === "auto" && inferred !== null;
        applyInferredSlot.hidden = !canPinInferred;
        applyInferredBtn.update({
          disabled: saving || !canPinInferred,
          label: inferred
            ? `Pin ${PROFILE_META[inferred.primaryProfile].shortLabel}`
            : "Pin inferred profile",
        });

        regimeMeta.textContent =
          sessionData.assumptions.length > 0
            ? `${sessionData.assumptions.length} captured`
            : visualMeta.shortLabel;
        renderAssumptionsBox(sessionData.assumptions);

        // Render active guardrails checklist (primary + optional secondary).
        checklistEl.replaceChildren();
        const items: string[] = [...visualMeta.checklist];
        const activeSecondary =
          cfg.secondaryProfile ??
          (cfg.primaryProfile === "auto" && inferred?.secondaryProfile !== visualProfile
            ? inferred?.secondaryProfile
            : undefined);
        if (activeSecondary) {
          items.push(
            `Blend (${PROFILE_META[activeSecondary].shortLabel}): ${PROFILE_META[activeSecondary].summary}`,
          );
        }
        for (const text of items) {
          const li = doc.createElement("li");
          li.textContent = text;
          checklistEl.append(li);
        }

        previewTabsInDisclosure?.update({ value: previewAgent });
        previewMdInDisclosure?.update({
          text: previewMarkdownFor(sessionData.previews, previewAgent),
        });
      }

      let reloadInFlight: Promise<void> | null = null;
      let reloadQueued = false;
      async function reloadSession(): Promise<void> {
        if (reloadInFlight) {
          reloadQueued = true;
          return reloadInFlight;
        }
        reloadInFlight = (async () => {
          do {
            reloadQueued = false;
            try {
              const fresh = await ctx.call<SessionPedagogySnapshot>("get-session-state", { sessionId });
              if (signal.aborted) return;
              sessionData = fresh;
              setError(null);
              render();
            } catch (error) {
              if (!signal.aborted) setError(errorMessage(error));
            }
          } while (reloadQueued && !signal.aborted);
        })().finally(() => {
          reloadInFlight = null;
        });
        return reloadInFlight;
      }

      const onGlobalState = () => {
        void reloadSession();
      };
      const onTranscriptUpdate = (updatedId: string) => {
        if (updatedId === sessionId) void reloadSession();
      };

      render();
      void reloadSession();
      stateListeners.add(onGlobalState);
      transcriptListeners.add(onTranscriptUpdate);

      return () => {
        stateListeners.delete(onGlobalState);
        transcriptListeners.delete(onTranscriptUpdate);
        profileBadge.dispose();
        scopeBadge.dispose();
        phaseBadge.dispose();
        primarySelect.dispose();
        secondarySelect.dispose();
        depthControl.dispose();
        familiaritySelect.dispose();
        clearOverrideBtn.dispose();
        applyInferredBtn.dispose();
        openSettingsBtn.dispose();
        regimeMarkdownHandle?.dispose();
        previewDisclosure.dispose();
        root.remove();
      };
    },
  });

  // Action + keyboard shortcut to open the Pedagogy side panel.
  const unregisterAction = ctx.registerAction({
    id: "open-pedagogy",
    name: "Domain Pedagogy",
    icon: COMPASS_ICON,
    shortcut: { scope: { sessions: [...SESSIONS] }, defaultBinding: "alt+p" },
    run(context) {
      if (context.surface === "session") {
        sidePanel.open(context.surfaceTarget);
      } else {
        sidePanel.open();
      }
    },
  });

  // Compact live status pill in the session top bar (with graceful placeAction fallback).
  let unregisterTopBar: () => void;
  if (typeof ctx.registerTopBarItem === "function") {
    unregisterTopBar = ctx.registerTopBarItem({
      id: "pedagogy-pill",
      label: "Domain Pedagogy",
      sessions: [...SESSIONS],
      width: 164,
      mount(slot, { signal, surfaceTarget, readContext }) {
        if (signal.aborted) return;
        const doc = slot.ownerDocument;
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "lh-dp-topbar-pill";
        button.title = "Open Domain Pedagogy & Assumptions panel (Alt+P)";

        const dot = doc.createElement("span");
        dot.className = "lh-dp-dot";
        const text = doc.createElement("span");
        text.className = "lh-dp-topbar-text";
        button.append(dot, text);
        slot.append(button);

        const initialCtx = readContext();
        const sessionId =
          initialCtx && initialCtx.surface === "session" ? initialCtx.sessionId : null;
        let inferred: InferredProfileRecommendation | null =
          initialCtx && initialCtx.surface === "session"
            ? extractProbeRecommendation(initialCtx.view.messages)
            : null;

        const updatePill = () => {
          if (signal.aborted) return;
          const { config, hasOverride } = resolveSessionConfig(state, sessionId);
          const visual = effectiveVisualProfile(config, inferred);
          const legacy = isLegacyDefaultConfig(config);
          text.textContent = formatCompactPillLabel(config, inferred);
          dot.style.backgroundColor = legacy ? "var(--muted-foreground)" : PROFILE_META[visual].badgeColor;
          button.dataset.customized = hasOverride || !legacy ? "true" : "false";
          button.setAttribute(
            "aria-label",
            `Domain Pedagogy: ${PROFILE_META[visual].label}, depth ${config.targetDepth}${hasOverride ? " (session override)" : ""}`,
          );
        };

        button.onclick = () => {
          sidePanel.open(surfaceTarget);
        };

        updatePill();
        if (sessionId) {
          void ctx
            .call<SessionPedagogySnapshot>("get-session-state", { sessionId })
            .then((snap) => {
              if (signal.aborted) return;
              inferred = snap.inferredFromProbe;
              updatePill();
            })
            .catch(() => {});
        }

        const onTranscriptUpdate = (updatedId: string) => {
          if (!sessionId || updatedId !== sessionId) return;
          void ctx
            .call<SessionPedagogySnapshot>("get-session-state", { sessionId })
            .then((snap) => {
              if (signal.aborted) return;
              inferred = snap.inferredFromProbe;
              updatePill();
            })
            .catch(() => {});
        };

        stateListeners.add(updatePill);
        transcriptListeners.add(onTranscriptUpdate);

        return () => {
          stateListeners.delete(updatePill);
          transcriptListeners.delete(onTranscriptUpdate);
          button.onclick = null;
          button.remove();
        };
      },
    });
  } else {
    unregisterTopBar = ctx.placeAction({
      id: "open-pedagogy-topbar",
      actionId: "open-pedagogy",
      location: "top-bar",
      sessions: [...SESSIONS],
    });
  }

  subscriptions.push(
    ctx.onNotification((event) => {
      if (event.topic === "state-changed" && event.data && typeof event.data === "object") {
        applyState(event.data as PluginStateSnapshot);
      }
    }),
  );

  subscriptions.push(
    ctx.onAppEvent((event) => {
      if (
        (event.type === "turn-settled" || event.type === "record-changed") &&
        typeof event.chatId === "string"
      ) {
        for (const listener of [...transcriptListeners]) {
          try {
            listener(event.chatId);
          } catch {
            // Isolate listener errors.
          }
        }
      }
    }),
  );

  subscriptions.push(
    ctx.onResync(() => {
      void refreshState().catch((error) => {
        if (!disposed) console.error("Domain Pedagogy resync failed:", error);
      });
    }),
  );

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    subscriptions.splice(0).forEach((unsub) => unsub());
    stateListeners.clear();
    transcriptListeners.clear();
    unregisterTopBar();
    unregisterAction();
    sidePanel.dispose();
    unregisterSettings();
  };

  ctx.cleanup(dispose);

  try {
    await refreshState();
  } catch (error) {
    dispose();
    throw error;
  }

  return dispose;
}
