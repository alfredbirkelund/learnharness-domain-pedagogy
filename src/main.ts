import type {
  PluginAgentKind,
  PluginBadgeProps,
  PluginButtonProps,
  PluginFocusableWidgetHandle,
  PluginFrontendContext,
  PluginInputProps,
  PluginMarkdownProps,
  PluginSelectOption,
  PluginSelectProps,
  PluginSettingsSchema,
  PluginSidePanelContext,
  PluginTextareaProps,
  PluginTreeProps,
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
  STORAGE_SCHEMA_VERSION,
  TARGET_DEPTHS,
  cloneConfig,
  cloneFolderContext,
  formatCompactPillLabel,
  isLegacyDefaultConfig,
  isLegacyPassthrough,
  isValidFolderId,
  normalizeAttachedPath,
  resolveSessionContext,
  slugifyEntityId,
  type AssumptionsRegimeEntry,
  type ConcreteDomainProfile,
  type DomainPedagogyProfile,
  type FamiliarityHint,
  type FolderContextConfig,
  type InferredProfileRecommendation,
  type PedagogyPromptBundle,
  type PluginStateSnapshot,
  type SessionPedagogyConfig,
  type SessionPedagogySnapshot,
  type SyllabusItem,
  type TargetDepth,
} from "./contract.ts";
import { assemblePromptBundle } from "./prompts.ts";
import { SyllabusTreeController, pathBasename } from "./syllabus-tree.ts";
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

interface DesktopBridge {
  chooseAttachmentFolder?: () => Promise<string | null>;
}

function getDesktopFolderPicker(): (() => Promise<string | null>) | null {
  const lh = (globalThis as { lh?: DesktopBridge }).lh;
  return typeof lh?.chooseAttachmentFolder === "function"
    ? () => lh.chooseAttachmentFolder!()
    : null;
}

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

function sortedFolders(folders: Record<string, FolderContextConfig>): FolderContextConfig[] {
  return Object.values(folders).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
    a.folderId.localeCompare(b.folderId),
  );
}

function folderSelectOptions(folders: Record<string, FolderContextConfig>): PluginSelectOption[] {
  const options: PluginSelectOption[] = [{ value: "", label: "None (Session Only)" }];
  for (const folder of sortedFolders(folders)) {
    options.push({ value: folder.folderId, label: `${folder.name} (${folder.folderId})` });
  }
  return options;
}

function resolveFolderSelectProps(
  currentState: PluginStateSnapshot,
  currentSession: SessionPedagogySnapshot,
): { options: PluginSelectOption[]; value: string } {
  const options = folderSelectOptions(currentState.folders);
  const candidate = currentSession.folderId ?? "";
  const stateMayLagSession =
    currentSession.revision > currentState.revision ||
    (currentState.revision === 0 && Object.keys(currentState.folders).length === 0);
  if (
    candidate &&
    currentSession.folder &&
    currentSession.folder.folderId === candidate &&
    stateMayLagSession &&
    !options.some((opt) => opt.value === candidate)
  ) {
    options.push({
      value: candidate,
      label: `${currentSession.folder.name} (${candidate})`,
    });
  }
  const value = options.some((opt) => opt.value === candidate) ? candidate : "";
  return { options, value };
}

function parentTopicOptions(items: readonly SyllabusItem[]): PluginSelectOption[] {
  const options: PluginSelectOption[] = [{ value: "", label: "Top-level topic" }];
  for (const item of items) {
    options.push({ value: item.id, label: item.title });
  }
  return options;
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
    "**Legacy passthrough active (`axiomatic` · `L4` · `auto` familiarity, no folder context).**",
    "",
    "No extra system instructions are injected for this agent, so LearnHarness runs with its unmodified built-in prompt.",
    "Bind a Folder Context or select a domain profile, secondary blend, target depth other than `L4`, or starting familiarity hint to inject tailored instructions.",
  ].join("\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeSyllabus(items: readonly SyllabusItem[]): string {
  const done = items.filter((item) => item.status === "done").length;
  const active = items.filter((item) => item.status === "active").length;
  const queued = items.length - done - active;
  return `${done}/${items.length} done · ${active} active · ${queued} queued`;
}

function makeField(doc: Document, labelText: string) {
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
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  let state: PluginStateSnapshot = {
    version: STORAGE_SCHEMA_VERSION,
    revision: 0,
    defaults: cloneConfig(DEFAULT_PEDAGOGY_CONFIG),
    sessions: {},
    folders: {},
    sessionFolders: {},
    hostFolders: [],
    hostFolderApiSupported: false,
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

  // Dedicated Settings page: workspace defaults + Folder Contexts manager + live compiled preview.
  const unregisterSettings = ctx.registerSettings((container, signal) => {
    if (signal.aborted) return;
    const doc = container.ownerDocument;
    const root = doc.createElement("div");
    root.className = "lh-dp-settings";

    // --- Section 1: Workspace Pedagogy Defaults ---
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
      "Applies to teaching and practice sessions without a bound Folder Context or per-session override. Untouched defaults (Axiomatic · L4 · Auto) keep LearnHarness's native prompt unchanged.";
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
    previewTitle.textContent = "Default Instruction Preview";
    const previewTabsSlot = doc.createElement("div");
    previewHead.append(previewTitle, previewTabsSlot);
    const previewBody = doc.createElement("div");
    previewBody.className = "lh-dp-preview-box";
    previewSection.append(previewHead, previewBody);

    // --- Section 2: Folder Contexts Manager ---
    const foldersSection = doc.createElement("section");
    foldersSection.className = "lh-dp-card lh-dp-stack-sm";
    const foldersHead = doc.createElement("div");
    foldersHead.className = "lh-dp-row-between";
    const foldersTitleWrap = doc.createElement("div");
    foldersTitleWrap.className = "lh-dp-stack-xs";
    const foldersHeading = doc.createElement("h3");
    foldersHeading.className = "lh-dp-heading";
    foldersHeading.textContent = "Folder Contexts (Course Projects)";
    const foldersSubtitle = doc.createElement("p");
    foldersSubtitle.className = "lh-dp-muted";
    foldersSubtitle.textContent =
      "Bind pedagogy profiles, custom course instructions, local material paths, and syllabus checklists to folders. Bind any session to a folder from the Pedagogy side panel to inherit its full context automatically.";
    foldersTitleWrap.append(foldersHeading, foldersSubtitle);
    const newFolderSlot = doc.createElement("span");
    foldersHead.append(foldersTitleWrap, newFolderSlot);

    const hostFoldersNote = doc.createElement("div");
    hostFoldersNote.className = "lh-dp-host-folders";
    hostFoldersNote.hidden = true;

    const folderListHost = doc.createElement("div");
    folderListHost.className = "lh-dp-stack-sm";

    // Folder editor panel (created/toggled in-place)
    const editorCard = doc.createElement("div");
    editorCard.className = "lh-dp-editor-card lh-dp-stack-sm";
    editorCard.hidden = true;

    const editorTitleRow = doc.createElement("div");
    editorTitleRow.className = "lh-dp-row-between";
    const editorHeading = doc.createElement("span");
    editorHeading.className = "lh-dp-section-label";
    editorHeading.textContent = "Edit Folder Context";
    const editorModeBadge = doc.createElement("span");
    editorModeBadge.className = "lh-dp-mono-muted";
    editorTitleRow.append(editorHeading, editorModeBadge);

    const folderErrorBanner = doc.createElement("p");
    folderErrorBanner.className = "lh-dp-error";
    folderErrorBanner.setAttribute("role", "alert");
    folderErrorBanner.hidden = true;

    const nameField = makeField(doc, "Folder / Course Name");
    nameField.hint.textContent = "Display name shown in the Pedagogy panel and top bar (e.g., Financial Risk Management).";
    const idField = makeField(doc, "Folder ID");
    idField.hint.textContent = "Stable slug or sidebar folder ID (letters, digits, ., _, -).";

    const folderPrimaryField = makeField(doc, "Folder Domain Profile");
    const folderSecondaryField = makeField(doc, "Folder Secondary Blend");
    const folderDepthField = makeField(doc, "Folder Target Depth (L2–L5)");
    const folderFamiliarityField = makeField(doc, "Folder Familiarity Entry");

    const instructionsField = makeField(doc, "Custom Course Instructions");
    instructionsField.hint.textContent =
      "Injected into every Prober, Teacher, and Practice turn inside this folder (exam rubric, notation rules, textbook conventions).";

    const pathsWrap = doc.createElement("div");
    pathsWrap.className = "lh-dp-field";
    const pathsLabel = doc.createElement("span");
    pathsLabel.className = "lh-dp-field-label";
    pathsLabel.textContent = "Attached Course Files & Folders";
    const pathsAddRow = doc.createElement("div");
    pathsAddRow.className = "lh-dp-inline-form";
    const pathInputSlot = doc.createElement("div");
    pathInputSlot.className = "lh-dp-grow";
    const addPathBtnSlot = doc.createElement("span");
    const pickFolderBtnSlot = doc.createElement("span");
    pathsAddRow.append(pathInputSlot, addPathBtnSlot, pickFolderBtnSlot);
    const pathsHint = doc.createElement("p");
    pathsHint.className = "lh-dp-field-hint";
    pathsHint.textContent =
      "Add local file or directory paths (e.g., /courses/risk/syllabus.md or /courses/risk/lectures). Agents inspect them on demand via ls, find, grep, read, and pdf.";
    const draftPathsList = doc.createElement("div");
    draftPathsList.className = "lh-dp-path-list";
    pathsWrap.append(pathsLabel, pathsAddRow, pathsHint, draftPathsList);

    const editorActions = doc.createElement("div");
    editorActions.className = "lh-dp-action-row";
    const saveFolderSlot = doc.createElement("span");
    const cancelFolderSlot = doc.createElement("span");
    editorActions.append(saveFolderSlot, cancelFolderSlot);

    const folderPreviewWrap = doc.createElement("div");
    folderPreviewWrap.className = "lh-dp-stack-sm";
    const folderPreviewHead = doc.createElement("div");
    folderPreviewHead.className = "lh-dp-row-between";
    const folderPreviewLabel = doc.createElement("span");
    folderPreviewLabel.className = "lh-dp-section-label";
    folderPreviewLabel.textContent = "Live Compiled Folder Instruction Preview";
    const folderPreviewTabsSlot = doc.createElement("div");
    folderPreviewHead.append(folderPreviewLabel, folderPreviewTabsSlot);
    const folderPreviewBody = doc.createElement("div");
    folderPreviewBody.className = "lh-dp-preview-box";
    folderPreviewWrap.append(folderPreviewHead, folderPreviewBody);

    editorCard.append(
      editorTitleRow,
      folderErrorBanner,
      nameField.wrap,
      idField.wrap,
      folderPrimaryField.wrap,
      folderSecondaryField.wrap,
      folderDepthField.wrap,
      folderFamiliarityField.wrap,
      instructionsField.wrap,
      pathsWrap,
      editorActions,
      folderPreviewWrap,
    );

    foldersSection.append(foldersHead, hostFoldersNote, folderListHost, editorCard);
    root.append(header, errorBanner, rowsHost, previewSection, foldersSection);
    container.append(root);

    let previewAgent: PluginAgentKind = "teacher";
    let folderPreviewAgent: PluginAgentKind = "teacher";
    let saving = false;
    let settingsSaveToken = 0;

    interface FolderEditorDraft {
      isNew: boolean;
      folderId: string;
      idManuallyEdited: boolean;
      name: string;
      pedagogy: SessionPedagogyConfig;
      instructions: string;
      attachedPaths: string[];
      syllabusChecklist: SyllabusItem[];
      pathInput: string;
    }

    let editorDraft: FolderEditorDraft | null = null;
    let lastRenderedEditorDraft: FolderEditorDraft | null = null;
    let lastRenderedEditorSaving: boolean | null = null;
    let renderedDraftPathsKey: string | null = null;
    let renderedDraftPathsDisabled: boolean | null = null;
    let lastFolderPreviewAgent: PluginAgentKind | null = null;
    let lastFolderPreviewText: string | null = null;
    const dynamicDisposers: (() => void)[] = [];
    const draftPathDisposers: (() => void)[] = [];
    const draftPathButtons: PluginWidgetHandle<PluginButtonProps>[] = [];

    const clearDynamic = (list: (() => void)[]) => {
      list.splice(0).forEach((fn) => {
        try {
          fn();
        } catch {
          // Ignore stale cleanup.
        }
      });
    };

    const setError = (msg: string | null) => {
      errorBanner.hidden = !msg;
      errorBanner.textContent = msg ?? "";
    };

    const setFolderError = (msg: string | null) => {
      folderErrorBanner.hidden = !msg;
      folderErrorBanner.textContent = msg ?? "";
    };

    const openNewFolder = (preset?: { id: string; name: string }) => {
      setFolderError(null);
      editorDraft = {
        isNew: true,
        folderId: preset?.id ?? "",
        idManuallyEdited: Boolean(preset?.id),
        name: preset?.name ?? "",
        pedagogy: cloneConfig(state.defaults),
        instructions: "",
        attachedPaths: [],
        syllabusChecklist: [],
        pathInput: "",
      };
      render();
    };

    const openEditFolder = (folder: FolderContextConfig) => {
      setFolderError(null);
      const copy = cloneFolderContext(folder);
      editorDraft = {
        isNew: false,
        folderId: copy.folderId,
        idManuallyEdited: true,
        name: copy.name,
        pedagogy: copy.pedagogy,
        instructions: copy.instructions,
        attachedPaths: copy.attachedPaths,
        syllabusChecklist: copy.syllabusChecklist,
        pathInput: "",
      };
      render();
    };

    const saveDefaults = async (patch: Partial<SessionPedagogyConfig>) => {
      if (saving || disposed || signal.aborted) return;
      const token = ++settingsSaveToken;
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
        if (!disposed && !signal.aborted) setError(errorMessage(error));
        throw error;
      } finally {
        if (settingsSaveToken === token) {
          saving = false;
          if (!disposed && !signal.aborted) render();
        }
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
          if (saving || disposed || signal.aborted) return;
          const token = ++settingsSaveToken;
          saving = true;
          setError(null);
          render();
          try {
            const accepted = await ctx.call<PluginStateSnapshot>("reset-defaults");
            applyState(accepted);
          } catch (error) {
            if (!disposed && !signal.aborted) setError(errorMessage(error));
          } finally {
            if (settingsSaveToken === token) {
              saving = false;
              if (!disposed && !signal.aborted) render();
            }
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

    const newFolderBtn = ctx.ui.mountButton(
      newFolderSlot,
      {
        label: "New folder context",
        variant: "default",
        size: "sm",
        onClick: () => openNewFolder(),
      },
      { signal },
    );

    // Editor controlled widgets
    const folderNameInput: PluginFocusableWidgetHandle<PluginInputProps> = ctx.ui.mountInput(
      nameField.slot,
      {
        label: "Folder name",
        value: "",
        placeholder: "Financial Risk Management",
        onChange(value) {
          if (!editorDraft) return;
          editorDraft.name = value;
          folderNameInput.update({ value });
          if (editorDraft.isNew && !editorDraft.idManuallyEdited) {
            editorDraft.folderId = value.trim()
              ? slugifyEntityId(value, Object.keys(state.folders), "course-folder")
              : "";
            folderIdInput.update({ value: editorDraft.folderId });
          }
          syncEditorMeta();
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderIdInput: PluginFocusableWidgetHandle<PluginInputProps> = ctx.ui.mountInput(
      idField.slot,
      {
        label: "Folder ID",
        value: "",
        placeholder: "financial-risk-management",
        onChange(value) {
          if (!editorDraft || !editorDraft.isNew) return;
          editorDraft.idManuallyEdited = true;
          editorDraft.folderId = value;
          folderIdInput.update({ value });
          syncEditorMeta();
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderPrimarySelect = ctx.ui.mountSelect(
      folderPrimaryField.slot,
      {
        label: "Folder domain profile",
        value: DEFAULT_PEDAGOGY_CONFIG.primaryProfile,
        options: profileOptions(),
        onChange(value) {
          if (!editorDraft) return;
          const draft = editorDraft;
          draft.pedagogy = {
            ...draft.pedagogy,
            primaryProfile: value as DomainPedagogyProfile,
          };
          if (draft.pedagogy.secondaryProfile === draft.pedagogy.primaryProfile) {
            delete draft.pedagogy.secondaryProfile;
          }
          folderPrimarySelect.update({ value: draft.pedagogy.primaryProfile });
          folderPrimaryField.hint.textContent = PROFILE_META[draft.pedagogy.primaryProfile].disciplines;
          const secOpts = secondaryOptions(draft.pedagogy.primaryProfile);
          const secVal =
            draft.pedagogy.secondaryProfile &&
            secOpts.some((opt) => opt.value === draft.pedagogy.secondaryProfile)
              ? draft.pedagogy.secondaryProfile
              : "none";
          folderSecondarySelect.update({
            value: secVal,
            options: secOpts,
          });
          folderSecondaryField.hint.textContent = draft.pedagogy.secondaryProfile
            ? `Adds ${PROFILE_META[draft.pedagogy.secondaryProfile].shortLabel} check primitives.`
            : "Optional secondary discipline lens.";
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderSecondarySelect = ctx.ui.mountSelect(
      folderSecondaryField.slot,
      {
        label: "Folder secondary blend",
        value: "none",
        options: secondaryOptions(DEFAULT_PEDAGOGY_CONFIG.primaryProfile),
        onChange(value) {
          if (!editorDraft) return;
          const draft = editorDraft;
          const next = cloneConfig(draft.pedagogy);
          if (value === "none") delete next.secondaryProfile;
          else next.secondaryProfile = value as ConcreteDomainProfile;
          draft.pedagogy = next;
          const secOpts = secondaryOptions(draft.pedagogy.primaryProfile);
          const secVal =
            draft.pedagogy.secondaryProfile &&
            secOpts.some((opt) => opt.value === draft.pedagogy.secondaryProfile)
              ? draft.pedagogy.secondaryProfile
              : "none";
          folderSecondarySelect.update({ value: secVal, options: secOpts });
          folderSecondaryField.hint.textContent = draft.pedagogy.secondaryProfile
            ? `Adds ${PROFILE_META[draft.pedagogy.secondaryProfile].shortLabel} check primitives.`
            : "Optional secondary discipline lens.";
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderDepthControl = ctx.ui.mountSegmentedControl(
      folderDepthField.slot,
      {
        label: "Folder target depth",
        value: DEFAULT_PEDAGOGY_CONFIG.targetDepth,
        options: depthOptions(),
        onChange(value) {
          if (!editorDraft) return;
          editorDraft.pedagogy = {
            ...editorDraft.pedagogy,
            targetDepth: value as TargetDepth,
          };
          folderDepthControl.update({ value: editorDraft.pedagogy.targetDepth });
          folderDepthField.hint.textContent = DEPTH_META[editorDraft.pedagogy.targetDepth].description;
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderFamiliaritySelect = ctx.ui.mountSelect(
      folderFamiliarityField.slot,
      {
        label: "Folder familiarity hint",
        value: DEFAULT_PEDAGOGY_CONFIG.familiarityHint,
        options: familiarityOptions(),
        onChange(value) {
          if (!editorDraft) return;
          editorDraft.pedagogy = {
            ...editorDraft.pedagogy,
            familiarityHint: value as FamiliarityHint,
          };
          folderFamiliaritySelect.update({ value: editorDraft.pedagogy.familiarityHint });
          folderFamiliarityField.hint.textContent =
            FAMILIARITY_META[editorDraft.pedagogy.familiarityHint].description;
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderInstructionsInput: PluginFocusableWidgetHandle<PluginTextareaProps> =
      ctx.ui.mountTextarea(
        instructionsField.slot,
        {
          label: "Custom course instructions",
          value: "",
          rows: 5,
          placeholder:
            "State course scope, preferred notation, textbook edition, grading rubric, or exam focus...",
          onChange(value) {
            if (!editorDraft) return;
            editorDraft.instructions = value;
            folderInstructionsInput.update({ value });
            renderEditorPreview();
          },
        },
        { signal },
      );

    const draftPathInput = ctx.ui.mountInput(
      pathInputSlot,
      {
        label: "Attach file or folder path",
        value: "",
        placeholder: "/courses/risk/syllabus.md",
        onChange(value) {
          if (!editorDraft) return;
          editorDraft.pathInput = value;
          draftPathInput.update({ value });
        },
      },
      { signal },
    );

    const addDraftPath = (rawPath: string) => {
      if (!editorDraft) return;
      try {
        const clean = normalizeAttachedPath(rawPath);
        setFolderError(null);
        if (!editorDraft.attachedPaths.includes(clean)) {
          editorDraft.attachedPaths = [...editorDraft.attachedPaths, clean];
        }
        editorDraft.pathInput = "";
        draftPathInput.update({ value: "" });
        renderEditorPaths();
        renderEditorPreview();
      } catch (error) {
        setFolderError(errorMessage(error));
      }
    };

    const addPathBtn = ctx.ui.mountButton(
      addPathBtnSlot,
      {
        label: "Add path",
        variant: "outline",
        size: "sm",
        onClick() {
          if (!editorDraft || saving) return;
          addDraftPath(editorDraft.pathInput);
        },
      },
      { signal },
    );

    const desktopPicker = getDesktopFolderPicker();
    let pickFolderBtn: PluginWidgetHandle<PluginButtonProps> | undefined;
    if (desktopPicker) {
      pickFolderBtn = ctx.ui.mountButton(
        pickFolderBtnSlot,
        {
          label: "Browse folder…",
          variant: "ghost",
          size: "sm",
          async onClick() {
            if (saving || disposed || signal.aborted || !editorDraft) return;
            const activeDraft = editorDraft;
            const selected = await desktopPicker();
            if (editorDraft !== activeDraft || saving || disposed || signal.aborted || !selected) {
              return;
            }
            addDraftPath(selected);
          },
        },
        { signal },
      );
    } else {
      pickFolderBtnSlot.hidden = true;
    }

    const saveFolderBtn = ctx.ui.mountButton(
      saveFolderSlot,
      {
        label: "Save folder",
        variant: "default",
        size: "sm",
        async onClick() {
          if (!editorDraft || saving || disposed || signal.aborted) return;
          const draft = editorDraft;
          const trimmedName = draft.name.trim();
          const finalId =
            draft.folderId.trim() ||
            (trimmedName ? slugifyEntityId(trimmedName, Object.keys(state.folders), "course-folder") : "");
          if (!trimmedName) {
            setFolderError("Folder name is required.");
            return;
          }
          if (!isValidFolderId(finalId)) {
            setFolderError("Folder ID must start with a letter/digit and use only letters, digits, '.', '_', or '-'.");
            return;
          }
          if (draft.isNew && Object.hasOwn(state.folders, finalId)) {
            setFolderError(`A folder context with ID "${finalId}" already exists.`);
            return;
          }
          const token = ++settingsSaveToken;
          saving = true;
          setFolderError(null);
          render();
          try {
            const folderPayload: Record<string, unknown> = {
              folderId: finalId,
              name: trimmedName,
              pedagogy: draft.pedagogy,
              instructions: draft.instructions,
              attachedPaths: draft.attachedPaths,
            };
            // Omit syllabusChecklist on existing-folder updates so concurrent Side Panel checklist edits are preserved atomically.
            if (draft.isNew) {
              folderPayload.syllabusChecklist = draft.syllabusChecklist;
            }
            const accepted = await ctx.call<PluginStateSnapshot>("upsert-folder", {
              folder: folderPayload,
            });
            editorDraft = null;
            applyState(accepted);
          } catch (error) {
            if (!disposed && !signal.aborted) setFolderError(errorMessage(error));
          } finally {
            if (settingsSaveToken === token) {
              saving = false;
              if (!disposed && !signal.aborted) render();
            }
          }
        },
      },
      { signal },
    );

    const cancelFolderBtn = ctx.ui.mountButton(
      cancelFolderSlot,
      {
        label: "Cancel",
        variant: "outline",
        size: "sm",
        onClick() {
          if (saving) return;
          editorDraft = null;
          setFolderError(null);
          render();
        },
      },
      { signal },
    );

    const folderPreviewTabs = ctx.ui.mountSegmentedControl(
      folderPreviewTabsSlot,
      {
        label: "Folder preview agent",
        value: folderPreviewAgent,
        options: AGENT_OPTIONS,
        onChange(value) {
          folderPreviewAgent = value as PluginAgentKind;
          renderEditorPreview();
        },
      },
      { signal },
    );

    const folderPreviewMd = ctx.ui.mountMarkdown(
      folderPreviewBody,
      { text: "" },
      { signal },
    );

    function syncEditorMeta(): void {
      if (signal.aborted || !editorDraft) return;
      editorHeading.textContent = editorDraft.isNew
        ? "New Folder Context"
        : `Edit Folder: ${editorDraft.name || editorDraft.folderId}`;
      editorModeBadge.textContent = editorDraft.isNew ? "creating" : editorDraft.folderId;
    }

    function syncEditorControls(): void {
      if (signal.aborted || !editorDraft) return;
      const draft = editorDraft;
      folderNameInput.update({ value: draft.name, disabled: saving });
      folderIdInput.update({
        value: draft.folderId,
        disabled: saving || !draft.isNew,
        readOnly: !draft.isNew,
      });
      folderPrimarySelect.update({ value: draft.pedagogy.primaryProfile, disabled: saving });
      folderPrimaryField.hint.textContent = PROFILE_META[draft.pedagogy.primaryProfile].disciplines;
      const secOpts = secondaryOptions(draft.pedagogy.primaryProfile);
      const secVal =
        draft.pedagogy.secondaryProfile &&
        secOpts.some((opt) => opt.value === draft.pedagogy.secondaryProfile)
          ? draft.pedagogy.secondaryProfile
          : "none";
      folderSecondarySelect.update({
        value: secVal,
        options: secOpts,
        disabled: saving,
      });
      folderSecondaryField.hint.textContent = draft.pedagogy.secondaryProfile
        ? `Adds ${PROFILE_META[draft.pedagogy.secondaryProfile].shortLabel} check primitives.`
        : "Optional secondary discipline lens.";
      folderDepthControl.update({ value: draft.pedagogy.targetDepth, disabled: saving });
      folderDepthField.hint.textContent = DEPTH_META[draft.pedagogy.targetDepth].description;
      folderFamiliaritySelect.update({ value: draft.pedagogy.familiarityHint, disabled: saving });
      folderFamiliarityField.hint.textContent = FAMILIARITY_META[draft.pedagogy.familiarityHint].description;
      folderInstructionsInput.update({ value: draft.instructions, disabled: saving });
      draftPathInput.update({ value: draft.pathInput, disabled: saving });
      addPathBtn.update({ disabled: saving });
      pickFolderBtn?.update({ disabled: saving });
      saveFolderBtn.update({ disabled: saving });
      cancelFolderBtn.update({ disabled: saving });
    }

    function renderEditorPaths(force = false): void {
      if (signal.aborted) return;
      if (!editorDraft) {
        clearDynamic(draftPathDisposers);
        draftPathButtons.length = 0;
        draftPathsList.replaceChildren();
        renderedDraftPathsKey = null;
        renderedDraftPathsDisabled = null;
        return;
      }
      const nextKey = JSON.stringify(editorDraft.attachedPaths);
      if (!force && nextKey === renderedDraftPathsKey) {
        if (renderedDraftPathsDisabled !== saving) {
          for (const btn of draftPathButtons) {
            btn.update({ disabled: saving });
          }
          renderedDraftPathsDisabled = saving;
        }
        return;
      }
      clearDynamic(draftPathDisposers);
      draftPathButtons.length = 0;
      draftPathsList.replaceChildren();
      renderedDraftPathsKey = nextKey;
      renderedDraftPathsDisabled = saving;

      if (editorDraft.attachedPaths.length === 0) {
        const empty = doc.createElement("p");
        empty.className = "lh-dp-muted";
        empty.textContent = "No attached paths yet.";
        draftPathsList.append(empty);
        return;
      }

      for (const filePath of editorDraft.attachedPaths) {
        const row = doc.createElement("div");
        row.className = "lh-dp-path-row";
        const code = doc.createElement("span");
        code.className = "lh-dp-path-text";
        code.textContent = filePath;
        code.title = filePath;
        const rmSlot = doc.createElement("span");
        row.append(code, rmSlot);
        draftPathsList.append(row);
        const rmBtn = ctx.ui.mountButton(
          rmSlot,
          {
            label: "Remove",
            variant: "ghost",
            size: "xs",
            disabled: saving,
            onClick() {
              if (!editorDraft || saving) return;
              editorDraft.attachedPaths = editorDraft.attachedPaths.filter((p) => p !== filePath);
              renderEditorPaths();
              renderEditorPreview();
            },
          },
          { signal },
        );
        draftPathButtons.push(rmBtn);
        draftPathDisposers.push(() => rmBtn.dispose());
      }
    }

    function renderEditorPreview(): void {
      if (signal.aborted || !editorDraft) return;
      const draft = editorDraft;
      const liveChecklist =
        !draft.isNew && Object.hasOwn(state.folders, draft.folderId)
          ? state.folders[draft.folderId]!.syllabusChecklist
          : draft.syllabusChecklist;
      const previewFolder: FolderContextConfig = {
        folderId: draft.folderId.trim() || "preview-folder",
        name: draft.name.trim() || "Untitled Folder",
        pedagogy: draft.pedagogy,
        instructions: draft.instructions,
        attachedPaths: draft.attachedPaths,
        syllabusChecklist: liveChecklist,
        updatedAt: "",
      };
      const compiled = assemblePromptBundle(draft.pedagogy, { folderContext: previewFolder });
      const nextText = previewMarkdownFor(compiled, folderPreviewAgent);
      if (lastFolderPreviewAgent !== folderPreviewAgent) {
        folderPreviewTabs.update({ value: folderPreviewAgent });
        lastFolderPreviewAgent = folderPreviewAgent;
      }
      if (lastFolderPreviewText !== nextText) {
        folderPreviewMd.update({ text: nextText });
        lastFolderPreviewText = nextText;
      }
    }

    function renderEditor(): void {
      if (signal.aborted) return;
      editorCard.hidden = !editorDraft;
      if (!editorDraft) {
        lastRenderedEditorDraft = null;
        lastRenderedEditorSaving = null;
        lastFolderPreviewText = null;
        renderEditorPaths();
        return;
      }
      syncEditorMeta();
      if (lastRenderedEditorDraft !== editorDraft || lastRenderedEditorSaving !== saving) {
        syncEditorControls();
        lastRenderedEditorDraft = editorDraft;
        lastRenderedEditorSaving = saving;
      }
      renderEditorPaths();
      renderEditorPreview();
    }

    function renderFolderList(): void {
      clearDynamic(dynamicDisposers);
      folderListHost.replaceChildren();
      hostFoldersNote.replaceChildren();

      const unconfiguredHost = state.hostFolders.filter(
        (hf) => !Object.hasOwn(state.folders, hf.id),
      );
      if (unconfiguredHost.length > 0) {
        hostFoldersNote.hidden = false;
        const label = doc.createElement("span");
        label.className = "lh-dp-muted";
        label.textContent = "Discovered sidebar folders:";
        hostFoldersNote.append(label);
        for (const hf of unconfiguredHost) {
          const slot = doc.createElement("span");
          hostFoldersNote.append(slot);
          const btn = ctx.ui.mountButton(
            slot,
            {
              label: `Configure ${hf.name}`,
              variant: "outline",
              size: "xs",
              disabled: saving,
              onClick: () => openNewFolder({ id: hf.id, name: hf.name }),
            },
            { signal },
          );
          dynamicDisposers.push(() => btn.dispose());
        }
      } else {
        hostFoldersNote.hidden = true;
      }

      const list = sortedFolders(state.folders);
      if (list.length === 0) {
        const empty = doc.createElement("p");
        empty.className = "lh-dp-muted";
        empty.textContent =
          "No Folder Contexts configured yet. Click \"New folder context\" to bind course instructions, local materials, pedagogy, and a syllabus checklist.";
        folderListHost.append(empty);
        return;
      }

      for (const folder of list) {
        const item = doc.createElement("div");
        item.className = "lh-dp-folder-row";

        const info = doc.createElement("div");
        info.className = "lh-dp-stack-xs lh-dp-grow";
        const topLine = doc.createElement("div");
        topLine.className = "lh-dp-row";
        const nameEl = doc.createElement("span");
        nameEl.className = "lh-dp-folder-name";
        nameEl.textContent = folder.name;
        const idEl = doc.createElement("span");
        idEl.className = "lh-dp-mono-muted";
        idEl.textContent = folder.folderId;
        const badgeSlotEl = doc.createElement("span");
        topLine.append(nameEl, idEl, badgeSlotEl);

        const metaLine = doc.createElement("p");
        metaLine.className = "lh-dp-muted";
        const pathCount = folder.attachedPaths.length;
        const topicCount = folder.syllabusChecklist.length;
        const instrSummary = folder.instructions.trim() ? "Custom instructions" : "No custom instructions";
        metaLine.textContent = `${instrSummary} · ${pathCount} path${pathCount === 1 ? "" : "s"} · ${topicCount} syllabus topic${topicCount === 1 ? "" : "s"}`;
        info.append(topLine, metaLine);

        const actions = doc.createElement("div");
        actions.className = "lh-dp-row";
        const editSlot = doc.createElement("span");
        const deleteSlot = doc.createElement("span");
        actions.append(editSlot, deleteSlot);

        item.append(info, actions);
        folderListHost.append(item);

        const fBadge = ctx.ui.mountBadge(
          badgeSlotEl,
          {
            text: formatCompactPillLabel(folder.pedagogy),
            color: PROFILE_META[folder.pedagogy.primaryProfile].badgeColor,
          },
          { signal },
        );
        const editBtn = ctx.ui.mountButton(
          editSlot,
          {
            label: "Edit",
            variant: "outline",
            size: "xs",
            disabled: saving,
            onClick: () => openEditFolder(folder),
          },
          { signal },
        );
        const deleteBtn = ctx.ui.mountButton(
          deleteSlot,
          {
            label: "Delete",
            variant: "destructive",
            size: "xs",
            disabled: saving,
            async onClick() {
              if (saving || disposed || signal.aborted) return;
              const token = ++settingsSaveToken;
              saving = true;
              setError(null);
              render();
              try {
                const accepted = await ctx.call<PluginStateSnapshot>("delete-folder", {
                  folderId: folder.folderId,
                });
                if (editorDraft && !editorDraft.isNew && editorDraft.folderId === folder.folderId) {
                  editorDraft = null;
                }
                applyState(accepted);
              } catch (error) {
                if (!disposed && !signal.aborted) setError(errorMessage(error));
              } finally {
                if (settingsSaveToken === token) {
                  saving = false;
                  if (!disposed && !signal.aborted) render();
                }
              }
            },
          },
          { signal },
        );
        dynamicDisposers.push(
          () => fBadge.dispose(),
          () => editBtn.dispose(),
          () => deleteBtn.dispose(),
        );
      }
    }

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
      newFolderBtn.update({ disabled: saving });
      renderFolderList();
      renderEditor();
    }

    render();
    stateListeners.add(render);

    return () => {
      stateListeners.delete(render);
      clearDynamic(dynamicDisposers);
      clearDynamic(draftPathDisposers);
      draftPathButtons.length = 0;
      badgeHandle.dispose();
      resetHandle.dispose();
      rowsHandle.dispose();
      previewTabsHandle.dispose();
      previewMdHandle.dispose();
      newFolderBtn.dispose();
      folderNameInput.dispose();
      folderIdInput.dispose();
      folderPrimarySelect.dispose();
      folderSecondarySelect.dispose();
      folderDepthControl.dispose();
      folderFamiliaritySelect.dispose();
      folderInstructionsInput.dispose();
      draftPathInput.dispose();
      addPathBtn.dispose();
      pickFolderBtn?.dispose();
      saveFolderBtn.dispose();
      cancelFolderBtn.dispose();
      folderPreviewTabs.dispose();
      folderPreviewMd.dispose();
      root.remove();
    };
  });

  // Registered restorable Side Panel: folder binding + overrides + attached materials + mountTree syllabus + Assumptions Box.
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
        heading.textContent = "Domain Pedagogy & Folder Contexts";
        const note = doc.createElement("p");
        note.className = "lh-dp-muted";
        note.textContent =
          "Open any teaching or practice session to bind a Folder Context, manage attached materials and syllabus progress, configure per-session pedagogy overrides, and inspect live Assumptions & Regime Boxes.";
        const folderSummary = doc.createElement("p");
        folderSummary.className = "lh-dp-mono-muted";
        const metaRow = doc.createElement("div");
        metaRow.className = "lh-dp-row";
        const badgeSlot = doc.createElement("span");
        const settingsSlot = doc.createElement("span");
        metaRow.append(badgeSlot, settingsSlot);
        card.append(heading, note, folderSummary, metaRow);
        root.append(card);

        const badge = ctx.ui.mountBadge(
          badgeSlot,
          { text: `Default: ${formatCompactPillLabel(state.defaults)}` },
          { signal },
        );
        const btn = ctx.ui.mountButton(
          settingsSlot,
          {
            label: "Manage folders & defaults",
            variant: "outline",
            size: "sm",
            onClick: () => ctx.app.openSettings(),
          },
          { signal },
        );
        const sync = () => {
          if (signal.aborted) return;
          const legacy = isLegacyDefaultConfig(state.defaults);
          const count = Object.keys(state.folders).length;
          folderSummary.textContent = `${count} configured folder context${count === 1 ? "" : "s"}`;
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
      const initialResolved = resolveSessionContext(state, sessionId);
      const initialInferred = extractProbeRecommendation(view.messages);
      let sessionData: SessionPedagogySnapshot = {
        sessionId,
        effective: initialResolved.config,
        pedagogySource: initialResolved.pedagogySource,
        hasOverride: initialResolved.hasOverride,
        basePedagogy: initialResolved.basePedagogy,
        defaults: cloneConfig(state.defaults),
        folder: initialResolved.folder,
        folderId: initialResolved.folderId,
        hostFolderId: null,
        bindingSource: initialResolved.bindingSource,
        inferredFromProbe: initialInferred,
        isLegacyDefault: isLegacyDefaultConfig(initialResolved.config),
        isLegacyPassthrough: isLegacyPassthrough(initialResolved.config, initialResolved.folder),
        previews: assemblePromptBundle(initialResolved.config, {
          inferredFromProbe: initialInferred,
          folderContext: initialResolved.folder,
        }),
        assumptions: extractAssumptionsRegimeBoxes(view.messages),
        revision: state.revision,
      };

      let saving = false;
      let activeSaveToken = 0;
      let sessionReqSeq = 0;
      let lastMountedFolderId: string | null = sessionData.folder?.folderId ?? null;
      let previewExpanded = false;
      let previewAgent: PluginAgentKind =
        view.phase === "practice" ? "practice" : view.phase === "probe" ? "prober" : "teacher";
      let quickPathDraft = "";
      let newTopicTitle = "";
      let newTopicParentId = "";
      let newTopicPath = "";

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

      // Folder / Course binding card
      const folderCard = doc.createElement("section");
      folderCard.className = "lh-dp-card lh-dp-stack-sm";
      const folderHead = doc.createElement("div");
      folderHead.className = "lh-dp-row-between";
      const folderHeading = doc.createElement("span");
      folderHeading.className = "lh-dp-section-label";
      folderHeading.textContent = "Folder / Course Context";
      const manageFoldersSlot = doc.createElement("span");
      folderHead.append(folderHeading, manageFoldersSlot);
      const folderSelectSlot = doc.createElement("div");
      const folderMetaNote = doc.createElement("p");
      folderMetaNote.className = "lh-dp-field-hint";
      folderCard.append(folderHead, folderSelectSlot, folderMetaNote);

      // Pedagogy selector card
      const selectorCard = doc.createElement("section");
      selectorCard.className = "lh-dp-card lh-dp-stack-sm";
      const inheritanceNotice = doc.createElement("div");
      inheritanceNotice.className = "lh-dp-inheritance-banner";

      const primaryField = makeField(doc, "Domain Profile");
      const secondaryField = makeField(doc, "Secondary Blend");
      const depthField = makeField(doc, "Target Depth (L2–L5)");
      const familiarityField = makeField(doc, "Familiarity Entry");

      const actionRow = doc.createElement("div");
      actionRow.className = "lh-dp-action-row";
      const clearOverrideSlot = doc.createElement("span");
      const applyInferredSlot = doc.createElement("span");
      const openSettingsSlot = doc.createElement("span");
      actionRow.append(clearOverrideSlot, applyInferredSlot, openSettingsSlot);

      selectorCard.append(
        inheritanceNotice,
        primaryField.wrap,
        secondaryField.wrap,
        depthField.wrap,
        familiarityField.wrap,
        actionRow,
      );

      // Attached Paths quick card (shown when bound to a folder)
      const pathsCard = doc.createElement("section");
      pathsCard.className = "lh-dp-card lh-dp-stack-sm";
      pathsCard.hidden = true;
      const pathsHead = doc.createElement("div");
      pathsHead.className = "lh-dp-row-between";
      const pathsTitle = doc.createElement("span");
      pathsTitle.className = "lh-dp-section-label";
      pathsTitle.textContent = "Attached Course Materials";
      const pathsCount = doc.createElement("span");
      pathsCount.className = "lh-dp-mono-muted";
      pathsHead.append(pathsTitle, pathsCount);
      const panelPathList = doc.createElement("div");
      panelPathList.className = "lh-dp-path-list";
      const quickPathRow = doc.createElement("div");
      quickPathRow.className = "lh-dp-inline-form";
      const quickPathInputSlot = doc.createElement("div");
      quickPathInputSlot.className = "lh-dp-grow";
      const quickPathAddSlot = doc.createElement("span");
      const quickPathBrowseSlot = doc.createElement("span");
      quickPathRow.append(quickPathInputSlot, quickPathAddSlot, quickPathBrowseSlot);
      pathsCard.append(pathsHead, panelPathList, quickPathRow);

      // Syllabus Checklist card rendered with ctx.ui.mountTree (shown when bound to a folder)
      const syllabusCard = doc.createElement("section");
      syllabusCard.className = "lh-dp-card lh-dp-stack-sm";
      syllabusCard.hidden = true;
      const syllabusHead = doc.createElement("div");
      syllabusHead.className = "lh-dp-row-between";
      const syllabusTitle = doc.createElement("span");
      syllabusTitle.className = "lh-dp-section-label";
      syllabusTitle.textContent = "Syllabus Checklist";
      const syllabusProgress = doc.createElement("span");
      syllabusProgress.className = "lh-dp-mono-muted";
      syllabusHead.append(syllabusTitle, syllabusProgress);

      const treeEmptyNote = doc.createElement("p");
      treeEmptyNote.className = "lh-dp-muted";
      treeEmptyNote.textContent = "No syllabus topics yet. Add topics below to keep sessions aligned with your course sequence.";

      // Caller-owned horizontal scroll container per docs/plugin-tree-contract.md.
      const treeScroller = doc.createElement("div");
      treeScroller.className = "lh-dp-tree-scroller";
      const treeInner = doc.createElement("div");
      treeInner.className = "lh-dp-tree-inner";
      treeScroller.append(treeInner);

      const selectedTopicNote = doc.createElement("div");
      selectedTopicNote.className = "lh-dp-selected-topic";
      selectedTopicNote.hidden = true;

      const addTopicWrap = doc.createElement("div");
      addTopicWrap.className = "lh-dp-add-topic lh-dp-stack-xs";
      const addTopicTitleSlot = doc.createElement("div");
      const addTopicMetaRow = doc.createElement("div");
      addTopicMetaRow.className = "lh-dp-inline-form";
      const addTopicParentSlot = doc.createElement("div");
      addTopicParentSlot.className = "lh-dp-grow";
      const addTopicPathSlot = doc.createElement("div");
      addTopicPathSlot.className = "lh-dp-grow";
      const addTopicBtnSlot = doc.createElement("span");
      addTopicMetaRow.append(addTopicParentSlot, addTopicBtnSlot);
      addTopicWrap.append(addTopicTitleSlot, addTopicPathSlot, addTopicMetaRow);

      syllabusCard.append(
        syllabusHead,
        treeEmptyNote,
        treeScroller,
        selectedTopicNote,
        addTopicWrap,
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

      root.append(
        header,
        errorBanner,
        folderCard,
        selectorCard,
        pathsCard,
        syllabusCard,
        regimeCard,
        previewCard,
      );

      const setError = (msg: string | null) => {
        errorBanner.hidden = !msg;
        errorBanner.textContent = msg ?? "";
      };

      function acceptSessionSnapshot(
        next: SessionPedagogySnapshot,
        expectedSeq?: number,
      ): boolean {
        if (disposed || signal.aborted) return false;
        if (next.sessionId !== sessionId) return false;
        if (expectedSeq !== undefined && expectedSeq !== sessionReqSeq) return false;
        if (next.sessionId === sessionData.sessionId && next.revision < sessionData.revision) {
          return false;
        }
        if (expectedSeq === undefined) {
          // Accepted mutation supersedes any older in-flight get-session-state RPC.
          sessionReqSeq += 1;
        }
        sessionData = next;
        return true;
      }

      async function runPanelMutation(fn: () => Promise<void>): Promise<void> {
        if (saving || disposed || signal.aborted) return;
        const token = ++activeSaveToken;
        saving = true;
        setError(null);
        render();
        try {
          await fn();
        } catch (error) {
          if (!disposed && !signal.aborted) setError(errorMessage(error));
        } finally {
          if (activeSaveToken === token) {
            saving = false;
            if (!disposed && !signal.aborted) render();
          }
        }
      }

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

      const manageFoldersBtn = ctx.ui.mountButton(
        manageFoldersSlot,
        {
          label: "Manage",
          variant: "ghost",
          size: "xs",
          onClick: () => ctx.app.openSettings(),
        },
        { signal },
      );

      const initialFolderSelect = resolveFolderSelectProps(state, sessionData);
      const folderSelect = ctx.ui.mountSelect(
        folderSelectSlot,
        {
          label: "Folder / Course context",
          value: initialFolderSelect.value,
          options: initialFolderSelect.options,
          disabled: saving,
          async onChange(value) {
            if (saving) return;
            await runPanelMutation(async () => {
              const accepted = await ctx.call<SessionPedagogySnapshot>("bind-session-folder", {
                sessionId,
                folderId: value || null,
              });
              acceptSessionSnapshot(accepted);
            });
          },
        },
        { signal },
      );

      const saveSessionPatch = async (patch: Partial<SessionPedagogyConfig>) => {
        if (saving) return;
        await runPanelMutation(async () => {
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
          acceptSessionSnapshot(accepted);
        });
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

      const initialSecondaryOpts = secondaryOptions(sessionData.effective.primaryProfile);
      const initialSecondaryVal =
        sessionData.effective.secondaryProfile &&
        initialSecondaryOpts.some((opt) => opt.value === sessionData.effective.secondaryProfile)
          ? sessionData.effective.secondaryProfile
          : "none";
      const secondarySelect: PluginFocusableWidgetHandle<PluginSelectProps> = ctx.ui.mountSelect(
        secondaryField.slot,
        {
          label: "Secondary blend",
          value: initialSecondaryVal,
          options: initialSecondaryOpts,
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
          label: sessionData.folder ? "Reset to folder default" : "Use workspace defaults",
          variant: "outline",
          size: "sm",
          disabled: !sessionData.hasOverride,
          async onClick() {
            if (saving) return;
            await runPanelMutation(async () => {
              const accepted = await ctx.call<SessionPedagogySnapshot>("clear-session-config", {
                sessionId,
              });
              acceptSessionSnapshot(accepted);
            });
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
            if (saving) return;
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
          label: "Settings",
          variant: "ghost",
          size: "sm",
          onClick: () => ctx.app.openSettings(),
        },
        { signal },
      );

      // Quick attached path controls
      const quickPathInput = ctx.ui.mountInput(
        quickPathInputSlot,
        {
          label: "Attach material path",
          value: quickPathDraft,
          placeholder: "/courses/risk/notes.md",
          onChange(value) {
            quickPathDraft = value;
            quickPathInput.update({ value });
          },
        },
        { signal },
      );

      const addPanelPath = async (rawPath: string) => {
        if (saving || disposed || signal.aborted) return;
        const fid = sessionData.folderId;
        if (!fid) return;
        let clean: string;
        try {
          clean = normalizeAttachedPath(rawPath);
        } catch (error) {
          setError(errorMessage(error));
          return;
        }
        await runPanelMutation(async () => {
          const accepted = await ctx.call<PluginStateSnapshot>("add-folder-path", {
            folderId: fid,
            path: clean,
          });
          quickPathDraft = "";
          applyState(accepted);
          await reloadSession();
        });
      };

      const removePanelPath = async (filePath: string) => {
        if (saving || disposed || signal.aborted) return;
        const fid = sessionData.folderId;
        if (!fid) return;
        await runPanelMutation(async () => {
          const accepted = await ctx.call<PluginStateSnapshot>("remove-folder-path", {
            folderId: fid,
            path: filePath,
          });
          applyState(accepted);
          await reloadSession();
        });
      };

      const quickPathAddBtn = ctx.ui.mountButton(
        quickPathAddSlot,
        {
          label: "Add",
          variant: "outline",
          size: "sm",
          onClick: () => addPanelPath(quickPathDraft),
        },
        { signal },
      );

      const desktopPicker = getDesktopFolderPicker();
      let quickPathBrowseBtn: PluginWidgetHandle<PluginButtonProps> | undefined;
      if (desktopPicker) {
        quickPathBrowseBtn = ctx.ui.mountButton(
          quickPathBrowseSlot,
          {
            label: "Browse",
            variant: "ghost",
            size: "sm",
            async onClick() {
              if (saving || disposed || signal.aborted) return;
              const activeFolderId = sessionData.folderId;
              if (!activeFolderId) return;
              const picked = await desktopPicker();
              if (
                !picked ||
                saving ||
                disposed ||
                signal.aborted ||
                sessionData.folderId !== activeFolderId
              ) {
                return;
              }
              await addPanelPath(picked);
            },
          },
          { signal },
        );
      } else {
        quickPathBrowseSlot.hidden = true;
      }

      // Syllabus tree controller + host mountTree widget
      const treeController = new SyllabusTreeController({
        async onCycleStatus(itemId) {
          if (saving || disposed || signal.aborted) return;
          const fid = sessionData.folderId;
          if (!fid) return;
          await runPanelMutation(async () => {
            const accepted = await ctx.call<PluginStateSnapshot>("cycle-syllabus-item-status", {
              folderId: fid,
              itemId,
            });
            applyState(accepted);
            await reloadSession();
          });
        },
        async onRemove(itemId) {
          if (saving || disposed || signal.aborted) return;
          const fid = sessionData.folderId;
          if (!fid) return;
          await runPanelMutation(async () => {
            const accepted = await ctx.call<PluginStateSnapshot>("remove-syllabus-item", {
              folderId: fid,
              itemId,
            });
            applyState(accepted);
            await reloadSession();
          });
        },
        onSelect() {
          renderSelectedTopic();
        },
        onExpandChange() {
          updateSyllabusTree();
        },
      });

      const syllabusTreeHandle: PluginWidgetHandle<PluginTreeProps> | undefined =
        typeof ctx.ui.mountTree === "function"
          ? ctx.ui.mountTree(
              treeInner,
              treeController.buildTreeProps(sessionData.folder?.syllabusChecklist ?? [], saving),
              { signal },
            )
          : undefined;

      const addTopicTitleInput = ctx.ui.mountInput(
        addTopicTitleSlot,
        {
          label: "New syllabus topic title",
          value: newTopicTitle,
          placeholder: "Add topic (e.g., Duration & Convexity)",
          onChange(value) {
            newTopicTitle = value;
            addTopicTitleInput.update({ value });
          },
        },
        { signal },
      );

      const addTopicPathInput = ctx.ui.mountInput(
        addTopicPathSlot,
        {
          label: "Optional topic file path",
          value: newTopicPath,
          placeholder: "Optional bound path (e.g., /courses/risk/ch04.pdf)",
          onChange(value) {
            newTopicPath = value;
            addTopicPathInput.update({ value });
          },
        },
        { signal },
      );

      const addTopicParentSelect = ctx.ui.mountSelect(
        addTopicParentSlot,
        {
          label: "Parent syllabus topic",
          value: newTopicParentId,
          options: parentTopicOptions(sessionData.folder?.syllabusChecklist ?? []),
          onChange(value) {
            const opts = parentTopicOptions(sessionData.folder?.syllabusChecklist ?? []);
            newTopicParentId = opts.some((opt) => opt.value === value) ? value : "";
            addTopicParentSelect.update({ value: newTopicParentId, options: opts });
          },
        },
        { signal },
      );

      const addTopicBtn = ctx.ui.mountButton(
        addTopicBtnSlot,
        {
          label: "Add topic",
          variant: "outline",
          size: "sm",
          async onClick() {
            if (saving || disposed || signal.aborted) return;
            const fid = sessionData.folderId;
            if (!fid || !sessionData.folder) return;
            const title = newTopicTitle.trim();
            if (!title) {
              setError("Topic title is required.");
              return;
            }
            const attachedPaths: string[] = [];
            if (newTopicPath.trim()) {
              try {
                attachedPaths.push(normalizeAttachedPath(newTopicPath));
              } catch (error) {
                setError(errorMessage(error));
                return;
              }
            }
            const id = slugifyEntityId(
              title,
              sessionData.folder.syllabusChecklist.map((item) => item.id),
              "topic",
            );
            const parentId = newTopicParentId;
            await runPanelMutation(async () => {
              const accepted = await ctx.call<PluginStateSnapshot>("upsert-syllabus-item", {
                folderId: fid,
                item: {
                  id,
                  title,
                  ...(parentId ? { parentId } : {}),
                  attachedPaths,
                  status: "queued",
                },
              });
              newTopicTitle = "";
              newTopicPath = "";
              newTopicParentId = "";
              applyState(accepted);
              await reloadSession();
            });
          },
        },
        { signal },
      );

      const panelPathDisposers: (() => void)[] = [];
      const panelPathButtons: PluginWidgetHandle<PluginButtonProps>[] = [];
      let renderedPanelPathsFolderId: string | null = null;
      let renderedPanelPathsKey: string | null = null;
      let renderedPanelPathsDisabled: boolean | null = null;

      const clearPanelPaths = () => {
        panelPathDisposers.splice(0).forEach((fn) => {
          try {
            fn();
          } catch {
            // Ignore stale cleanup.
          }
        });
        panelPathButtons.length = 0;
        panelPathList.replaceChildren();
        renderedPanelPathsFolderId = null;
        renderedPanelPathsKey = null;
        renderedPanelPathsDisabled = null;
      };

      let regimeMarkdownHandle: PluginWidgetHandle<PluginMarkdownProps> | undefined;
      let lastAssumptionsRenderKey: string | null = null;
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

      function renderSelectedTopic(): void {
        const folder = sessionData.folder;
        const selectedId = treeController.getSelectedId();
        if (!folder || !selectedId) {
          selectedTopicNote.hidden = true;
          selectedTopicNote.textContent = "";
          return;
        }
        const topic = folder.syllabusChecklist.find((item) => item.id === selectedId);
        if (!topic) {
          selectedTopicNote.hidden = true;
          selectedTopicNote.textContent = "";
          return;
        }
        const parts = [`Selected: ${topic.title} [${topic.status}]`];
        if (topic.attachedPaths.length > 0) {
          parts.push(`Paths: ${topic.attachedPaths.join(", ")}`);
        }
        if (topic.notes) {
          parts.push(`Notes: ${topic.notes}`);
        }
        selectedTopicNote.hidden = false;
        selectedTopicNote.textContent = parts.join(" · ");
      }

      function updateSyllabusTree(itemsOverride?: readonly SyllabusItem[]): void {
        const items = itemsOverride ?? (sessionData.folder?.syllabusChecklist ?? []);
        syllabusTreeHandle?.update(treeController.buildTreeProps(items, saving));
        treeEmptyNote.hidden = items.length > 0;
        treeScroller.hidden = items.length === 0;
        renderSelectedTopic();
      }

      function renderPanelPaths(): void {
        const folder = sessionData.folder;
        if (!folder) {
          clearPanelPaths();
          return;
        }

        pathsCount.textContent = `${folder.attachedPaths.length} bound`;
        const nextKey = JSON.stringify(folder.attachedPaths);
        if (
          renderedPanelPathsFolderId === folder.folderId &&
          renderedPanelPathsKey === nextKey
        ) {
          if (renderedPanelPathsDisabled !== saving) {
            for (const btn of panelPathButtons) {
              btn.update({ disabled: saving });
            }
            renderedPanelPathsDisabled = saving;
          }
          return;
        }

        clearPanelPaths();
        renderedPanelPathsFolderId = folder.folderId;
        renderedPanelPathsKey = nextKey;
        renderedPanelPathsDisabled = saving;

        if (folder.attachedPaths.length === 0) {
          const empty = doc.createElement("p");
          empty.className = "lh-dp-muted";
          empty.textContent = "No files or folders bound yet.";
          panelPathList.append(empty);
          return;
        }

        for (const filePath of folder.attachedPaths) {
          const row = doc.createElement("div");
          row.className = "lh-dp-path-row";
          const labelEl = doc.createElement("span");
          labelEl.className = "lh-dp-path-text";
          labelEl.textContent = pathBasename(filePath);
          labelEl.title = filePath;
          const rmSlot = doc.createElement("span");
          row.append(labelEl, rmSlot);
          panelPathList.append(row);

          const rmBtn = ctx.ui.mountButton(
            rmSlot,
            {
              label: "Remove",
              variant: "ghost",
              size: "xs",
              disabled: saving,
              onClick: () => removePanelPath(filePath),
            },
            { signal },
          );
          panelPathButtons.push(rmBtn);
          panelPathDisposers.push(() => rmBtn.dispose());
        }
      }

      function renderAssumptionsBox(entries: readonly AssumptionsRegimeEntry[]): void {
        if (entries.length === 0) {
          const visualProfile = effectiveVisualProfile(
            sessionData.effective,
            sessionData.inferredFromProbe,
          );
          const emptyText =
            visualProfile === "model-conditional"
              ? "No Assumptions & Regime Box in this transcript yet. On the next Teacher turn, the tutor will state an explicit Assumptions & Regime Box before deriving any result."
              : "No explicit Assumptions & Regime Box detected in this transcript yet. Boxes emitted by the tutor appear here automatically.";
          const nextKey = `empty:${emptyText}`;
          if (lastAssumptionsRenderKey === nextKey) return;
          regimeMarkdownHandle?.dispose();
          regimeMarkdownHandle = undefined;
          regimeLiveSlot.replaceChildren();
          const empty = doc.createElement("p");
          empty.className = "lh-dp-muted";
          empty.textContent = emptyText;
          regimeLiveSlot.append(empty);
          lastAssumptionsRenderKey = nextKey;
          return;
        }

        const combined = entries
          .slice(0, 2)
          .map((entry) => `**${entry.title}**\n\n${entry.markdown}`)
          .join("\n\n---\n\n");
        const nextKey = `md:${combined}`;
        if (lastAssumptionsRenderKey === nextKey && regimeMarkdownHandle) {
          return;
        }
        if (regimeMarkdownHandle) {
          regimeMarkdownHandle.update({ text: combined });
        } else {
          regimeLiveSlot.replaceChildren();
          regimeMarkdownHandle = ctx.ui.mountMarkdown(
            regimeLiveSlot,
            { text: combined },
            { signal },
          );
        }
        lastAssumptionsRenderKey = nextKey;
      }

      function render(): void {
        if (signal.aborted) return;
        const cfg = sessionData.effective;
        const folder = sessionData.folder;
        const inferred = sessionData.inferredFromProbe;
        const visualProfile = effectiveVisualProfile(cfg, inferred);
        const visualMeta = PROFILE_META[visualProfile];

        profileBadge.update({
          text: formatCompactPillLabel(cfg, inferred),
          color: sessionData.isLegacyPassthrough ? undefined : visualMeta.badgeColor,
        });

        const scopeText =
          sessionData.pedagogySource === "session"
            ? folder
              ? `Session override · ${folder.name}`
              : "Session override"
            : sessionData.pedagogySource === "folder" && folder
              ? `Inherited: ${folder.name}`
              : "Workspace default";
        scopeBadge.update({
          text: scopeText,
          color:
            sessionData.pedagogySource === "session"
              ? "#d98a2b"
              : sessionData.pedagogySource === "folder"
                ? "#5294d6"
                : undefined,
        });

        // Folder binding card (always pass a value guaranteed to exist in options per validateSelect).
        const folderSelectProps = resolveFolderSelectProps(state, sessionData);
        folderSelect.update({
          value: folderSelectProps.value,
          options: folderSelectProps.options,
          disabled: saving,
        });
        if (folder) {
          const sourceLabel =
            sessionData.bindingSource === "host"
              ? "Auto-bound from host sidebar folder"
              : "Bound course folder";
          const instrHint = folder.instructions.trim()
            ? ` · ${folder.instructions.trim().slice(0, 90)}${folder.instructions.trim().length > 90 ? "…" : ""}`
            : "";
          folderMetaNote.textContent = `${sourceLabel}${instrHint}`;
        } else {
          folderMetaNote.textContent =
            Object.keys(state.folders).length === 0
              ? "No folders configured yet. Click Manage to create a Folder Context."
              : "Session only — select a folder to inherit course instructions, attached paths, pedagogy, and syllabus progress.";
        }

        // Pedagogy inheritance indicator
        if (sessionData.pedagogySource === "folder" && folder) {
          inheritanceNotice.textContent = `Inherited from ${folder.name}`;
          inheritanceNotice.dataset.mode = "folder";
        } else if (sessionData.pedagogySource === "session" && folder) {
          inheritanceNotice.textContent = `Session Override (overriding ${folder.name})`;
          inheritanceNotice.dataset.mode = "override";
        } else if (sessionData.pedagogySource === "session") {
          inheritanceNotice.textContent = "Session Override (overriding workspace defaults)";
          inheritanceNotice.dataset.mode = "override";
        } else {
          inheritanceNotice.textContent = "Inherited from Workspace Defaults";
          inheritanceNotice.dataset.mode = "default";
        }

        primarySelect.update({
          value: cfg.primaryProfile,
          disabled: saving,
        });
        primaryField.hint.textContent =
          cfg.primaryProfile === "auto" && inferred
            ? `Inferred from probe_done: ${PROFILE_META[inferred.primaryProfile].label}${inferred.secondaryProfile ? ` + ${PROFILE_META[inferred.secondaryProfile].shortLabel}` : ""}.`
            : `${PROFILE_META[cfg.primaryProfile].disciplines}.`;

        const secOpts = secondaryOptions(cfg.primaryProfile);
        const secVal =
          cfg.secondaryProfile && secOpts.some((opt) => opt.value === cfg.secondaryProfile)
            ? cfg.secondaryProfile
            : "none";
        secondarySelect.update({
          value: secVal,
          options: secOpts,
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
        clearOverrideBtn.update({
          label: folder ? "Reset to folder default" : "Use workspace defaults",
          disabled: saving || !sessionData.hasOverride,
        });

        const canPinInferred = cfg.primaryProfile === "auto" && inferred !== null;
        applyInferredSlot.hidden = !canPinInferred;
        applyInferredBtn.update({
          disabled: saving || !canPinInferred,
          label: inferred
            ? `Pin ${PROFILE_META[inferred.primaryProfile].shortLabel}`
            : "Pin inferred profile",
        });

        // Attached Materials & Syllabus Checklist cards (when bound to a folder).
        const nextFolderId = folder?.folderId ?? null;
        if (folder) {
          if (lastMountedFolderId !== null && lastMountedFolderId !== nextFolderId) {
            treeController.reset();
            newTopicParentId = "";
          }
          lastMountedFolderId = nextFolderId;
          pathsCard.hidden = false;
          syllabusCard.hidden = false;

          quickPathInput.update({ value: quickPathDraft, disabled: saving });
          quickPathAddBtn.update({ disabled: saving });
          quickPathBrowseBtn?.update({ disabled: saving });
          renderPanelPaths();

          syllabusProgress.textContent = summarizeSyllabus(folder.syllabusChecklist);
          if (
            newTopicParentId &&
            !folder.syllabusChecklist.some((item) => item.id === newTopicParentId)
          ) {
            newTopicParentId = "";
          }
          addTopicTitleInput.update({ value: newTopicTitle, disabled: saving });
          addTopicPathInput.update({ value: newTopicPath, disabled: saving });
          addTopicParentSelect.update({
            value: newTopicParentId,
            options: parentTopicOptions(folder.syllabusChecklist),
            disabled: saving,
          });
          addTopicBtn.update({ disabled: saving });
          updateSyllabusTree(folder.syllabusChecklist);
        } else {
          if (lastMountedFolderId !== null) {
            treeController.reset();
            updateSyllabusTree([]);
            newTopicParentId = "";
            lastMountedFolderId = null;
          } else {
            treeEmptyNote.hidden = false;
            treeScroller.hidden = true;
            selectedTopicNote.hidden = true;
            selectedTopicNote.textContent = "";
          }
          clearPanelPaths();
          pathsCard.hidden = true;
          syllabusCard.hidden = true;
        }

        regimeMeta.textContent =
          sessionData.assumptions.length > 0
            ? `${sessionData.assumptions.length} captured`
            : visualMeta.shortLabel;
        renderAssumptionsBox(sessionData.assumptions);

        // Render active guardrails checklist (primary + optional secondary).
        checklistEl.replaceChildren();
        const items: string[] = [...visualMeta.checklist];
        const rawSecondary =
          cfg.secondaryProfile ??
          (cfg.primaryProfile === "auto" ? inferred?.secondaryProfile : undefined);
        const activeSecondary =
          rawSecondary && rawSecondary !== visualProfile ? rawSecondary : undefined;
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
        if (disposed || signal.aborted) return;
        if (reloadInFlight) {
          reloadQueued = true;
          return reloadInFlight;
        }
        reloadInFlight = (async () => {
          do {
            reloadQueued = false;
            const reqSeq = ++sessionReqSeq;
            try {
              const fresh = await ctx.call<SessionPedagogySnapshot>("get-session-state", { sessionId });
              if (disposed || signal.aborted) return;
              if (acceptSessionSnapshot(fresh, reqSeq)) {
                setError(null);
                render();
              }
            } catch (error) {
              if (!disposed && !signal.aborted && reqSeq === sessionReqSeq) {
                setError(errorMessage(error));
              }
            }
          } while (reloadQueued && !disposed && !signal.aborted);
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
        clearPanelPaths();
        profileBadge.dispose();
        scopeBadge.dispose();
        phaseBadge.dispose();
        manageFoldersBtn.dispose();
        folderSelect.dispose();
        primarySelect.dispose();
        secondarySelect.dispose();
        depthControl.dispose();
        familiaritySelect.dispose();
        clearOverrideBtn.dispose();
        applyInferredBtn.dispose();
        openSettingsBtn.dispose();
        quickPathInput.dispose();
        quickPathAddBtn.dispose();
        quickPathBrowseBtn?.dispose();
        syllabusTreeHandle?.dispose();
        treeController.dispose();
        addTopicTitleInput.dispose();
        addTopicPathInput.dispose();
        addTopicParentSelect.dispose();
        addTopicBtn.dispose();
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

  // Compact live status pill in the session top bar (strictly within the 192px LearnHarness width cap).
  let unregisterTopBar: () => void;
  if (typeof ctx.registerTopBarItem === "function") {
    unregisterTopBar = ctx.registerTopBarItem({
      id: "pedagogy-pill",
      label: "Domain Pedagogy",
      sessions: [...SESSIONS],
      width: 192,
      mount(slot, { signal, surfaceTarget, readContext }) {
        if (signal.aborted) return;
        const doc = slot.ownerDocument;
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "lh-dp-topbar-pill";
        button.title = "Open Domain Pedagogy & Folder Context panel (Alt+P)";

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
        let hostFolderId: string | null = null;
        let pillReqSeq = 0;

        const updatePill = () => {
          if (disposed || signal.aborted) return;
          const resolved = resolveSessionContext(state, sessionId, hostFolderId);
          const effectiveFolder = resolved.folder;
          const config = resolved.config;
          const visual = effectiveVisualProfile(config, inferred);
          const passthrough = isLegacyPassthrough(config, effectiveFolder);
          text.textContent = formatCompactPillLabel(config, inferred, effectiveFolder?.name);
          dot.style.backgroundColor = passthrough
            ? "var(--muted-foreground)"
            : PROFILE_META[visual].badgeColor;
          button.dataset.customized = resolved.hasOverride || !passthrough ? "true" : "false";
          const folderDesc = effectiveFolder ? `Folder ${effectiveFolder.name} · ` : "";
          const scopeDesc = resolved.hasOverride
            ? " (session override)"
            : effectiveFolder
              ? " (folder default)"
              : "";
          const fullSummary = `${folderDesc}Domain Pedagogy: ${PROFILE_META[visual].label}, depth ${config.targetDepth}${scopeDesc}`;
          button.title = `${fullSummary} (Alt+P)`;
          button.setAttribute("aria-label", fullSummary);
        };

        button.onclick = () => {
          sidePanel.open(surfaceTarget);
        };

        const syncFromSessionRpc = () => {
          if (!sessionId || disposed || signal.aborted) return;
          const reqSeq = ++pillReqSeq;
          void ctx
            .call<SessionPedagogySnapshot>("get-session-state", { sessionId })
            .then((snap) => {
              if (disposed || signal.aborted || reqSeq !== pillReqSeq) return;
              inferred = snap.inferredFromProbe;
              hostFolderId = snap.hostFolderId ?? null;
              updatePill();
            })
            .catch(() => {});
        };

        updatePill();
        syncFromSessionRpc();

        const onTranscriptUpdate = (updatedId: string) => {
          if (!sessionId || updatedId !== sessionId) return;
          syncFromSessionRpc();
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
