import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type {
  PluginAction,
  PluginActionPlacement,
  PluginFrontendContext,
  PluginRegisteredSidePanel,
  PluginSurfaceTarget,
  PluginTopBarItem,
  PluginTreeProps,
  PluginTreeRow,
  PluginUiContent,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";

class MockElement {
  readonly tagName: string;
  readonly ownerDocument: MockDocument;
  className = "";
  textContent = "";
  title = "";
  type = "";
  disabled = false;
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MockElement[] = [];
  parent: MockElement | null = null;
  onclick: (() => void) | null = null;

  constructor(tagName: string, ownerDocument: MockDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
  }
  append(...nodes: MockElement[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: MockElement[]) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  findText(): string {
    return [this.textContent, ...this.children.map((c) => c.findText())].filter(Boolean).join("\n");
  }
  findAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const out: MockElement[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) out.push(...child.findAll(predicate));
    return out;
  }
}

class MockDocument {
  createElement(tag: string) {
    return new MockElement(tag, this);
  }
}

/** Validate PluginTreeProps against the exact v0.9.2 LearnHarness `validatePluginTree` rules. */
function validateMockTree(tree: PluginTreeProps): void {
  assert.equal(typeof tree.label, "string");
  assert.ok(tree.label.trim().length > 0);
  const cols = new Set<string>();
  for (const col of tree.columns ?? []) {
    assert.equal(typeof col.key, "string");
    assert.equal(cols.has(col.key), false, `Duplicate tree column key: ${col.key}`);
    cols.add(col.key);
    if (typeof col.width === "number") {
      assert.ok(Number.isFinite(col.width) && col.width >= 0);
    } else {
      assert.ok(typeof col.width === "string" && col.width.trim().length > 0);
    }
  }
  const keys = new Set<string>();
  const visit = (rows: readonly PluginTreeRow[]) => {
    for (const row of rows) {
      assert.equal(typeof row.key, "string");
      assert.equal(keys.has(row.key), false, `Duplicate tree row key: ${row.key}`);
      keys.add(row.key);
      if (row.children) visit(row.children);
    }
  };
  visit(tree.rows);
}

test("frontend mounts settings folder manager, side panel folder binding + mountTree syllabus + overrides, and 192px top-bar pill", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-frontend-"));
  const dataDir = path.join(tempRoot, "data");
  const prevLh = (globalThis as { lh?: unknown }).lh;
  (globalThis as { lh?: unknown }).lh = {
    chooseAttachmentFolder: async () => "/courses/risk/picked-folder",
  };

  try {
    const backendAbort = new AbortController();
    const backendHandlers = new Map<string, (input: unknown) => unknown>();
    const notificationListeners = new Set<(ev: { pluginId: string; topic: string; data?: unknown }) => void>();
    const registeredInstructions = new Set<{ agents: string[]; text: string }>();

    const disposeBackend = activateBackend({
      dataDirectory: dataDir,
      signal: backendAbort.signal,
      handle(name, fn) {
        backendHandlers.set(name, fn);
        return () => backendHandlers.delete(name);
      },
      registerInstructions(contrib) {
        registeredInstructions.add(contrib);
        return () => registeredInstructions.delete(contrib);
      },
      events: {
        on: () => () => {},
        emit(topic, data) {
          for (const listener of [...notificationListeners]) {
            listener({ pluginId: "learnharness-domain-pedagogy", topic, data });
          }
        },
      },
      learning: {
        getSession(id) {
          if (id !== "chat_econ_1") return null;
          return {
            id,
            messages: [
              {
                id: "m1",
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text: "### Assumptions & Regime Box\n- Option-free bond\n- Parallel yield shift",
                  },
                ],
              },
            ],
          } as never;
        },
      },
    });

    const frontendAbort = new AbortController();
    const cleanups: (() => void)[] = [];
    let settingsMount: ((container: HTMLElement, signal: AbortSignal) => void | (() => void)) | undefined;
    let sidePanelDef: PluginRegisteredSidePanel | undefined;
    const openedPanels: (PluginSurfaceTarget | undefined)[] = [];
    let actionDef: PluginAction | undefined;
    let topBarDef: PluginTopBarItem | undefined;
    const placements: PluginActionPlacement[] = [];
    const widgetSnapshots: {
      kind: string;
      props: Record<string, unknown>;
      container: MockElement;
      disposed: boolean;
      treeMounts?: Map<string, { fn: PluginUiContent; host: MockElement; cleanup?: () => void }>;
    }[] = [];

    const mountTreeContent = (
      record: (typeof widgetSnapshots)[number],
      tree: PluginTreeProps,
      signal: AbortSignal,
    ) => {
      validateMockTree(tree);
      if (!record.treeMounts) record.treeMounts = new Map();
      const seenSlots = new Set<string>();
      const mountSlot = (slotKey: string, value: string | PluginUiContent) => {
        if (typeof value !== "function") return;
        seenSlots.add(slotKey);
        const prev = record.treeMounts!.get(slotKey);
        if (prev && prev.fn === value) return; // Stable identity preserved without remount!
        prev?.cleanup?.();
        const host = record.container.ownerDocument.createElement("div");
        record.container.append(host);
        const maybeCleanup = value(host as unknown as HTMLElement, signal);
        record.treeMounts!.set(slotKey, {
          fn: value,
          host,
          cleanup: typeof maybeCleanup === "function" ? maybeCleanup : undefined,
        });
      };
      const walk = (rows: readonly PluginTreeRow[]) => {
        for (const row of rows) {
          mountSlot(`${row.key}:content`, row.content);
          for (const [colKey, cell] of Object.entries(row.cells ?? {})) {
            mountSlot(`${row.key}:cell:${colKey}`, cell);
          }
          if (row.children && (!row.disclosure || row.disclosure.expanded)) {
            walk(row.children);
          }
        }
      };
      walk(tree.rows);
      for (const [slotKey, entry] of [...record.treeMounts.entries()]) {
        if (!seenSlots.has(slotKey)) {
          entry.cleanup?.();
          entry.host.remove();
          record.treeMounts.delete(slotKey);
        }
      }
    };

    const makeWidget = (
      kind: string,
      container: MockElement,
      initial: Record<string, unknown>,
      signal: AbortSignal,
    ) => {
      const record: (typeof widgetSnapshots)[number] = {
        kind,
        props: { ...initial },
        container,
        disposed: false,
      };
      widgetSnapshots.push(record);
      if (kind === "tree") {
        mountTreeContent(record, initial as unknown as PluginTreeProps, signal);
      }
      return {
        update(patch: Record<string, unknown>) {
          if (record.disposed) return;
          record.props = { ...record.props, ...patch };
          if (kind === "tree") {
            mountTreeContent(record, record.props as unknown as PluginTreeProps, signal);
          }
        },
        focus() {},
        dispose() {
          record.disposed = true;
          if (record.treeMounts) {
            for (const entry of record.treeMounts.values()) entry.cleanup?.();
            record.treeMounts.clear();
          }
        },
      };
    };

    const frontendCtx = {
      signal: frontendAbort.signal,
      cleanup: (fn: () => void) => cleanups.push(fn),
      registerSettings(mount: typeof settingsMount) {
        settingsMount = mount;
        return () => {
          settingsMount = undefined;
        };
      },
      registerSidePanel(panel: PluginRegisteredSidePanel) {
        sidePanelDef = panel;
        return {
          open(target?: PluginSurfaceTarget) {
            openedPanels.push(target);
            return { dispose() {} };
          },
          dispose() {
            sidePanelDef = undefined;
          },
        };
      },
      registerAction(action: PluginAction) {
        actionDef = action;
        return () => {
          actionDef = undefined;
        };
      },
      placeAction(placement: PluginActionPlacement) {
        placements.push(placement);
        return () => {};
      },
      registerTopBarItem(item: PluginTopBarItem) {
        topBarDef = item;
        return () => {
          topBarDef = undefined;
        };
      },
      async call(op: string, input?: unknown) {
        const fn = backendHandlers.get(op);
        assert.ok(fn, `Missing backend op: ${op}`);
        return fn(input);
      },
      onNotification(listener: (ev: { pluginId: string; topic: string; data?: unknown }) => void) {
        notificationListeners.add(listener);
        return () => notificationListeners.delete(listener);
      },
      onAppEvent: () => () => {},
      onResync: () => () => {},
      app: {
        pathname: () => "/chat/chat_econ_1",
        openSession() {},
        openHome() {},
        openView() {},
        openSettings() {},
      },
      ui: {
        mountBadge: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("badge", c, p, o.signal),
        mountButton: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("button", c, p, o.signal),
        mountSettingsRows: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("settingsRows", c, p, o.signal),
        mountSegmentedControl: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("segmented", c, p, o.signal),
        mountSelect: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("select", c, p, o.signal),
        mountInput: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("input", c, p, o.signal),
        mountTextarea: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("textarea", c, p, o.signal),
        mountDisclosure: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("disclosure", c, p, o.signal),
        mountMarkdown: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("markdown", c, p, o.signal),
        mountTree: (c: MockElement, p: Record<string, unknown>, o: { signal: AbortSignal }) =>
          makeWidget("tree", c, p, o.signal),
      },
    } as unknown as PluginFrontendContext;

    const disposeFrontend = await activateFrontend(frontendCtx);

    assert.ok(settingsMount, "Settings must be registered");
    assert.ok(sidePanelDef, "Side panel must be registered");
    assert.ok(actionDef, "Open-pedagogy action must be registered");
    assert.ok(topBarDef, "Top-bar pill item must be registered");
    assert.ok(topBarDef.width > 0 && topBarDef.width <= 192, "Top-bar width must respect 192px cap");
    assert.equal(placements.length, 0, "Should not duplicate top-bar action when registerTopBarItem is used");

    const doc = new MockDocument();

    // 1. Mount Settings page and create a Folder Context via UI widgets (including feature-detected desktop folder picker!).
    const settingsContainer = doc.createElement("div");
    const settingsSignal = new AbortController();
    const cleanupSettings = settingsMount(settingsContainer as unknown as HTMLElement, settingsSignal.signal);
    assert.ok(widgetSnapshots.some((w) => w.kind === "settingsRows"));

    const newFolderBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "New folder context",
    );
    assert.ok(newFolderBtn, "Settings should expose New folder context button");
    await (newFolderBtn.props.onClick as () => void)();

    const folderNameInput = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Folder name",
    )!;
    const folderPrimary = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder domain profile",
    )!;
    const folderSecondary = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder secondary blend",
    )!;
    const folderInstructions = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "textarea" && w.props.label === "Custom course instructions",
    )!;
    const folderPathInput = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Attach file or folder path",
    )!;
    const addPathBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Add path",
    )!;
    const browseBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Browse folder…",
    );
    assert.ok(browseBtn, "Feature-detected window.lh.chooseAttachmentFolder should enable Browse button");

    (folderNameInput.props.onChange as (v: string) => void)("Financial Risk Management");
    (folderPrimary.props.onChange as (v: string) => void)("model-conditional");
    (folderSecondary.props.onChange as (v: string) => void)("applied-quant");
    (folderInstructions.props.onChange as (v: string) => void)(
      "Focus on basis-point numerical checks and callable bond traps.",
    );
    (folderPathInput.props.onChange as (v: string) => void)("/courses/risk/syllabus.md");
    (addPathBtn.props.onClick as () => void)();
    await (browseBtn.props.onClick as () => Promise<void>)();

    // Live compiled folder preview should immediately show instructions and both paths!
    const folderPreviewMd = widgetSnapshots.find(
      (w) =>
        !w.disposed &&
        w.kind === "markdown" &&
        String(w.props.text).includes("Financial Risk Management") &&
        String(w.props.text).includes("/courses/risk/picked-folder"),
    );
    assert.ok(folderPreviewMd, "Live compiled folder preview must reflect draft instructions & paths");

    const saveFolderBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Save folder",
    )!;
    await (saveFolderBtn.props.onClick as () => Promise<void>)();

    // 2. Mount Top-Bar Pill and Side Panel for session chat_econ_1.
    const topSlot = doc.createElement("div");
    const target = {} as PluginSurfaceTarget;
    const topSignal = new AbortController();
    const cleanupTop = topBarDef.mount(topSlot as unknown as HTMLElement, {
      signal: topSignal.signal,
      surfaceTarget: target,
      readContext: () => ({
        placement: "top-bar",
        surface: "session",
        sessionId: "chat_econ_1",
        kind: "teaching",
        surfaceTarget: target,
        view: {
          sessionId: "chat_econ_1",
          kind: "teaching",
          title: "Duration & Convexity",
          messages: [],
          transcript: [],
          status: "ready",
          reconciliation: "ready",
          busy: false,
          compacting: false,
          phase: "teach",
          contextTokens: 1200,
          queuedSteers: [],
          composer: { text: "" },
          input: { type: "text", surfaceTarget: target },
        } as never,
      }),
    });

    const pillBtn = topSlot.children[0]!;
    assert.match(pillBtn.findText(), /Axiomatic · L4/);
    pillBtn.onclick?.();
    assert.deepEqual(openedPanels, [target]);

    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = sidePanelDef.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_econ_1",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: {
        sessionId: "chat_econ_1",
        kind: "teaching",
        title: "Duration & Convexity",
        messages: [
          {
            id: "m1",
            role: "assistant",
            content: [
              {
                type: "text",
                text: "### Assumptions & Regime Box\n- Option-free bond\n- Parallel yield shift",
              },
            ],
          },
        ],
        transcript: [],
        status: "ready",
        reconciliation: "ready",
        busy: false,
        compacting: false,
        phase: "teach",
        contextTokens: 1200,
        queuedSteers: [],
        composer: { text: "" },
        input: { type: "text", surfaceTarget: target },
      } as never,
    });

    await new Promise((r) => setTimeout(r, 15));

    // Verify Assumptions & Regime Box rendered through host mountMarkdown.
    const regimeMd = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "markdown" && String(w.props.text).includes("Option-free bond"),
    );
    assert.ok(regimeMd, "Live Assumptions & Regime Box should render via mountMarkdown");

    // 3. Bind session chat_econ_1 to Financial Risk Management from the Side Panel selector!
    const folderBindingSelect = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder / Course context",
    )!;
    assert.ok(folderBindingSelect);
    await (folderBindingSelect.props.onChange as (v: string) => Promise<void>)("financial-risk-management");

    // Top-bar pill now displays compact folder label + Econ+Q·L4, and backend instructions are active!
    assert.equal(registeredInstructions.size, 3);
    assert.match(pillBtn.findText(), /Financial… · Econ\+Q·L4/);
    assert.match(panelContainer.findText(), /Inherited from Financial Risk Management/);

    // 4. Add a syllabus topic with a bound file path and verify mountTree renders & cycles statuses!
    const topicTitleInput = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "New syllabus topic title",
    )!;
    const topicPathInput = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Optional topic file path",
    )!;
    const addTopicBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Add topic",
    )!;

    (topicTitleInput.props.onChange as (v: string) => void)("Duration & Convexity");
    (topicPathInput.props.onChange as (v: string) => void)("/courses/risk/lectures/04-duration.pdf");
    await (addTopicBtn.props.onClick as () => Promise<void>)();

    const treeWidget = widgetSnapshots.find((w) => !w.disposed && w.kind === "tree")!;
    assert.ok(treeWidget, "Syllabus checklist must mount via ctx.ui.mountTree");
    const treeRows = (treeWidget.props as unknown as PluginTreeProps).rows;
    assert.equal(treeRows.length, 1);
    assert.equal(treeRows[0]!.key, "duration-convexity");
    assert.equal(treeRows[0]!.selection?.checked, false);
    assert.equal(treeRows[0]!.selection?.indeterminate, false);

    // Remember mount-function reference to verify stable identity across controlled updates!
    const initialContentFn = treeRows[0]!.content;
    assert.match(treeWidget.container.findText(), /Duration & Convexity/);
    assert.match(treeWidget.container.findText(), /04-duration\.pdf/);
    assert.match(treeWidget.container.findText(), /Queued/);

    // Cycle status queued -> active via tree row selection.onChange (host Space / checkbox).
    await treeRows[0]!.selection!.onChange(true);
    const updatedRows1 = (treeWidget.props as unknown as PluginTreeProps).rows;
    assert.equal(updatedRows1[0]!.content, initialContentFn, "mountTree content function identity must stay stable across updates");
    assert.equal(updatedRows1[0]!.selection?.indeterminate, true);
    assert.equal(updatedRows1[0]!.selection?.checked, false);
    assert.match(treeWidget.container.findText(), /Active/);

    // Cycle status active -> done via status pill button click!
    const statusBtn = treeWidget.container.findAll((el) => el.className === "lh-dp-status-pill")[0];
    assert.ok(statusBtn);
    statusBtn.onclick?.();
    await new Promise((r) => setTimeout(r, 15));
    const updatedRows2 = (treeWidget.props as unknown as PluginTreeProps).rows;
    assert.equal(updatedRows2[0]!.selection?.checked, true);
    assert.match(treeWidget.container.findText(), /Done/);

    // 5. Add a nested child topic under duration-convexity and test disclosure collapse/re-expand + topic removal!
    const topicParentSelect = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Parent syllabus topic",
    )!;
    (topicParentSelect.props.onChange as (v: string) => void)("duration-convexity");
    (topicTitleInput.props.onChange as (v: string) => void)("Callable Bond Negative Convexity");
    (topicPathInput.props.onChange as (v: string) => void)("/courses/risk/notes/callable.md");
    await (addTopicBtn.props.onClick as () => Promise<void>)();

    const nestedRows = (treeWidget.props as unknown as PluginTreeProps).rows;
    assert.equal(nestedRows.length, 1);
    assert.equal(nestedRows[0]!.children?.length, 1);
    assert.equal(nestedRows[0]!.children![0]!.key, "callable-bond-negative-convexity");
    assert.equal(nestedRows[0]!.disclosure?.expanded, true);
    assert.match(treeWidget.container.findText(), /Callable Bond Negative Convexity/);

    // Collapse parent disclosure -> unmounts child slot cleanly; re-expand remounts!
    nestedRows[0]!.disclosure!.onChange(false);
    assert.equal((treeWidget.props as unknown as PluginTreeProps).rows[0]!.disclosure?.expanded, false);
    assert.doesNotMatch(treeWidget.container.findText(), /Callable Bond Negative Convexity/);
    (treeWidget.props as unknown as PluginTreeProps).rows[0]!.disclosure!.onChange(true);
    assert.equal((treeWidget.props as unknown as PluginTreeProps).rows[0]!.disclosure?.expanded, true);
    assert.match(treeWidget.container.findText(), /Callable Bond Negative Convexity/);

    // Quick add path directly from the Side Panel Attached Materials card!
    const quickPathInput = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Attach material path",
    )!;
    const quickAddBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Add",
    )!;
    (quickPathInput.props.onChange as (v: string) => void)("/courses/risk/exam-rubric.md");
    await (quickAddBtn.props.onClick as () => Promise<void>)();
    assert.match(panelContainer.findText(), /exam-rubric\.md/);

    // 6. Override session pedagogy on top of bound folder -> shows Reset to folder default -> clicking resets!
    const primarySelect = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Domain profile",
    )!;
    await (primarySelect.props.onChange as (val: string) => Promise<void>)("mechanistic");
    assert.match(panelContainer.findText(), /Session Override \(overriding Financial Risk Management\)/);

    const resetToFolderBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Reset to folder default",
    );
    assert.ok(resetToFolderBtn, "Bound session with override must offer Reset to folder default button");
    await (resetToFolderBtn.props.onClick as () => Promise<void>)();
    assert.match(panelContainer.findText(), /Inherited from Financial Risk Management/);

    // 7. Delete the folder from Settings -> cascades cleanly and returns top-bar pill to Axiomatic · L4!
    const deleteFolderBtn = widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Delete",
    );
    assert.ok(deleteFolderBtn, "Settings folder list should expose Delete button");
    await (deleteFolderBtn.props.onClick as () => Promise<void>)();
    await new Promise((r) => setTimeout(r, 15));
    assert.match(pillBtn.findText(), /Axiomatic · L4/);

    if (typeof cleanupSettings === "function") cleanupSettings();
    if (typeof cleanupPanel === "function") cleanupPanel();
    if (typeof cleanupTop === "function") cleanupTop();
    disposeFrontend();
    disposeBackend();
  } finally {
    if (prevLh === undefined) delete (globalThis as { lh?: unknown }).lh;
    else (globalThis as { lh?: unknown }).lh = prevLh;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
