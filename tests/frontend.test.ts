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
  PluginSelectProps,
  PluginSurfaceTarget,
  PluginTopBarItem,
  PluginTreeProps,
  PluginTreeRow,
  PluginUiContent,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import {
  formatCompactPillLabel,
  type PluginStateSnapshot,
  type SessionPedagogySnapshot,
} from "../src/contract.ts";
import { activate as activateFrontend } from "../src/main.ts";
import { assemblePromptBundle } from "../src/prompts.ts";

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

/** Validate PluginSelectProps against the exact v0.9.2 LearnHarness `validateSelect` rules
 * (`components/plugin-ui-controls.tsx:50-58`), used for both `mountSelect` and `mountSegmentedControl`. */
function validateMockSelect(props: PluginSelectProps): void {
  if (typeof props.label !== "string" || !props.label.trim()) {
    throw new TypeError("Widget labels must be nonblank strings.");
  }
  if (props.disabled !== undefined && typeof props.disabled !== "boolean") {
    throw new TypeError("disabled must be a boolean.");
  }
  if (typeof props.onChange !== "function") {
    throw new TypeError("onChange must be a function.");
  }
  if (typeof props.value !== "string") {
    throw new TypeError("value must be a string.");
  }
  if (!Array.isArray(props.options)) {
    throw new TypeError("options must be an array.");
  }
  const seen = new Set<string>();
  for (const option of props.options) {
    if (typeof option.value !== "string") {
      throw new TypeError("Option value must be a string.");
    }
    if (typeof option.label !== "string" || !option.label.trim()) {
      throw new TypeError("Widget labels must be nonblank strings.");
    }
    if (option.disabled !== undefined && typeof option.disabled !== "boolean") {
      throw new TypeError("Option disabled must be a boolean.");
    }
    if (seen.has(option.value)) {
      throw new TypeError("Option values must be unique.");
    }
    seen.add(option.value);
  }
  if (!seen.has(props.value)) {
    throw new TypeError("value must identify an option.");
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockSessionView(
  sessionId: string,
  target: PluginSurfaceTarget,
  messages: unknown[] = [],
  title = "Duration & Convexity",
) {
  return {
    sessionId,
    kind: "teaching",
    title,
    messages,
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
  } as never;
}

interface WidgetSnapshot {
  kind: string;
  props: Record<string, unknown>;
  container: MockElement;
  disposed: boolean;
  updateCount: number;
  treeMounts?: Map<string, { fn: PluginUiContent; host: MockElement; cleanup?: () => void }>;
}

function createFrontendHarness(options: {
  dataDir: string;
  learning?: Record<string, unknown>;
  callInterceptor?: (
    op: string,
    input: unknown,
    invoke: () => unknown,
  ) => unknown | Promise<unknown>;
} ) {
  const backendAbort = new AbortController();
  const backendHandlers = new Map<string, (input: unknown) => unknown>();
  const notificationListeners = new Set<(ev: { pluginId: string; topic: string; data?: unknown }) => void>();
  const appEventListeners = new Set<(ev: Record<string, unknown>) => void>();
  const registeredInstructions = new Set<{ agents: string[]; text: string }>();

  const disposeBackend = activateBackend({
    dataDirectory: options.dataDir,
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
    learning: options.learning as never,
  });

  const frontendAbort = new AbortController();
  const cleanups: (() => void)[] = [];
  let settingsMount: ((container: HTMLElement, signal: AbortSignal) => void | (() => void)) | undefined;
  let sidePanelDef: PluginRegisteredSidePanel | undefined;
  const openedPanels: (PluginSurfaceTarget | undefined)[] = [];
  let actionDef: PluginAction | undefined;
  let topBarDef: PluginTopBarItem | undefined;
  const placements: PluginActionPlacement[] = [];
  const widgetSnapshots: WidgetSnapshot[] = [];

  const mountTreeContent = (
    record: WidgetSnapshot,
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
      if (prev && prev.fn === value) return;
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
    if (kind === "select" || kind === "segmented") {
      validateMockSelect(initial as unknown as PluginSelectProps);
    }
    const record: WidgetSnapshot = {
      kind,
      props: { ...initial },
      container,
      disposed: false,
      updateCount: 0,
    };
    widgetSnapshots.push(record);
    if (kind === "tree") {
      mountTreeContent(record, initial as unknown as PluginTreeProps, signal);
    }
    return {
      update(patch: Record<string, unknown>) {
        if (record.disposed) return;
        const nextProps = { ...record.props, ...patch };
        if (kind === "select" || kind === "segmented") {
          validateMockSelect(nextProps as unknown as PluginSelectProps);
        }
        record.props = nextProps;
        record.updateCount += 1;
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
      const invoke = () => {
        const fn = backendHandlers.get(op);
        assert.ok(fn, `Missing backend op: ${op}`);
        return fn(input);
      };
      if (options.callInterceptor) {
        return options.callInterceptor(op, input, invoke);
      }
      return invoke();
    },
    onNotification(listener: (ev: { pluginId: string; topic: string; data?: unknown }) => void) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onAppEvent(listener: (ev: Record<string, unknown>) => void) {
      appEventListeners.add(listener);
      return () => appEventListeners.delete(listener);
    },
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

  return {
    frontendCtx,
    widgetSnapshots,
    registeredInstructions,
    openedPanels,
    placements,
    backendCall<T = unknown>(op: string, input?: unknown): T {
      const fn = backendHandlers.get(op);
      assert.ok(fn, `Missing backend op: ${op}`);
      return fn(input) as T;
    },
    fireAppEvent(event: Record<string, unknown>) {
      for (const listener of [...appEventListeners]) listener(event);
    },
    get settingsMount() {
      return settingsMount;
    },
    get sidePanelDef() {
      return sidePanelDef;
    },
    get actionDef() {
      return actionDef;
    },
    get topBarDef() {
      return topBarDef;
    },
    disposeBackend,
  };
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
      if (kind === "select" || kind === "segmented") {
        validateMockSelect(initial as unknown as PluginSelectProps);
      }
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
          const nextProps = { ...record.props, ...patch };
          if (kind === "select" || kind === "segmented") {
            validateMockSelect(nextProps as unknown as PluginSelectProps);
          }
          record.props = nextProps;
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

test("BLOCKING #1 regression: strict validateSelect rejects invalid values and folderSelect survives cold-start restore and post-delete async gap", async () => {
  // Confirm our mock validateMockSelect enforces LearnHarness v0.9.2 TypeError semantics.
  assert.throws(
    () =>
      validateMockSelect({
        label: "Folder / Course context",
        value: "deleted-folder",
        options: [{ value: "", label: "None (Session Only)" }],
        onChange() {},
      }),
    (err: unknown) => err instanceof TypeError && err.message === "value must identify an option.",
  );

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-select-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    let delayInitialGetState = true;
    const initialGetStateGate = deferred<PluginStateSnapshot>();
    let delayPostDeleteSession = false;
    const postDeleteSessionGates: Deferred<SessionPedagogySnapshot>[] = [];

    const harness = createFrontendHarness({
      dataDir,
      callInterceptor(op, _input, invoke) {
        if (op === "get-state" && delayInitialGetState) {
          delayInitialGetState = false;
          const result = invoke() as PluginStateSnapshot;
          // Return deferred promise so side panel mounts BEFORE state.folders is hydrated!
          void result;
          return initialGetStateGate.promise;
        }
        if (op === "get-session-state" && delayPostDeleteSession) {
          const gate = deferred<SessionPedagogySnapshot>();
          postDeleteSessionGates.push(gate);
          return gate.promise;
        }
        return invoke();
      },
    });

    // Seed backend with a folder bound to chat_cold BEFORE frontend hydrates state.
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "frm-cold",
        name: "Financial Risk",
        pedagogy: {
          primaryProfile: "model-conditional",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Cold start test.",
        attachedPaths: [],
        syllabusChecklist: [],
      },
    });
    harness.backendCall("bind-session-folder", {
      sessionId: "chat_cold",
      folderId: "frm-cold",
    });

    // Start activation — get-state is still pending, so frontend state.folders is {} (revision 0)!
    const activatePromise = activateFrontend(harness.frontendCtx);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(harness.sidePanelDef, "Side panel should register synchronously before get-state completes");

    // Mount side panel on cold start while state.folders is still empty.
    const doc = new MockDocument();
    const target = {} as PluginSurfaceTarget;
    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = harness.sidePanelDef.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_cold",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: makeMockSessionView("chat_cold", target),
    });

    // get-session-state resolves immediately with folderId="frm-cold" while state.folders is STILL {}!
    await new Promise((r) => setTimeout(r, 15));
    const folderSelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder / Course context",
    )!;
    assert.equal(folderSelect.props.value, "frm-cold", "Cold-start folderSelect must include and display bound folder without throwing");
    assert.ok(
      (folderSelect.props.options as { value: string }[]).some((o) => o.value === "frm-cold"),
    );

    // Finish cold-start hydration.
    initialGetStateGate.resolve(harness.backendCall<PluginStateSnapshot>("get-state"));
    const disposeFrontend = await activatePromise;

    // Now test the post-delete async gap: delete frm-cold while Side Panel's reloadSession RPC is delayed,
    // and force a Side Panel render() during that async gap!
    delayPostDeleteSession = true;
    const settingsContainer = doc.createElement("div");
    const settingsSignal = new AbortController();
    const cleanupSettings = harness.settingsMount!(settingsContainer as unknown as HTMLElement, settingsSignal.signal);
    const deleteBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Delete",
    )!;
    await (deleteBtn.props.onClick as () => Promise<void>)();

    // At this exact moment, state.folders is {}, but Side Panel's get-session-state hasn't resolved yet
    // so sessionData.folderId is STILL "frm-cold"! Trigger a Side Panel render() via primarySelect!
    assert.ok(postDeleteSessionGates.length > 0, "Side panel reload should be in flight after delete-folder");
    const primarySelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Domain profile",
    )!;
    // Triggers render() synchronously (saving=true) during the gap — MUST NOT throw TypeError!
    const patchPromise = (primarySelect.props.onChange as (v: string) => Promise<void>)("mechanistic");
    assert.equal(folderSelect.props.value, "", "Deleted folder value must coerce cleanly to empty string during async gap");
    await patchPromise;

    // Resolve delayed get-session-state cleanly.
    delayPostDeleteSession = false;
    const latestSnap = harness.backendCall<SessionPedagogySnapshot>("get-session-state", {
      sessionId: "chat_cold",
    });
    for (const gate of postDeleteSessionGates) gate.resolve(latestSnap);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(folderSelect.props.value, "");

    if (typeof cleanupSettings === "function") cleanupSettings();
    if (typeof cleanupPanel === "function") cleanupPanel();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("BLOCKING #2 regression: Side Panel ignores stale get-session-state revisions and guards all concurrent mutations + quickPathBrowseBtn", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-race-"));
  const dataDir = path.join(tempRoot, "data");
  const prevLh = (globalThis as { lh?: unknown }).lh;
  const pickerGate = deferred<string | null>();
  (globalThis as { lh?: unknown }).lh = {
    chooseAttachmentFolder: () => pickerGate.promise,
  };

  try {
    const staleSessionGate = deferred<SessionPedagogySnapshot>();
    let holdFirstSessionGet = true;
    let holdSetSessionConfig = false;
    const setSessionGate = deferred<SessionPedagogySnapshot>();
    const mutationOpsCalled: string[] = [];

    const harness = createFrontendHarness({
      dataDir,
      callInterceptor(op, _input, invoke) {
        if (
          op === "bind-session-folder" ||
          op === "set-session-config" ||
          op === "clear-session-config" ||
          op === "add-folder-path" ||
          op === "remove-folder-path" ||
          op === "upsert-syllabus-item" ||
          op === "cycle-syllabus-item-status" ||
          op === "remove-syllabus-item"
        ) {
          mutationOpsCalled.push(op);
        }
        if (op === "get-session-state" && holdFirstSessionGet) {
          holdFirstSessionGet = false;
          // Capture stale revision snapshot now, deliver it later AFTER a newer mutation!
          const staleSnap = invoke() as SessionPedagogySnapshot;
          return staleSessionGate.promise.then(() => staleSnap);
        }
        if (op === "set-session-config" && holdSetSessionConfig) {
          holdSetSessionConfig = false;
          const result = invoke() as SessionPedagogySnapshot;
          return setSessionGate.promise.then(() => result);
        }
        return invoke();
      },
    });

    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "frm",
        name: "Risk",
        pedagogy: { primaryProfile: "axiomatic", targetDepth: "L4", familiarityHint: "auto" },
        instructions: "",
        attachedPaths: ["/courses/risk/syllabus.md"],
        syllabusChecklist: [
          { id: "t1", title: "Topic 1", attachedPaths: [], status: "queued" },
        ],
      },
    });
    harness.backendCall("bind-session-folder", { sessionId: "chat_race", folderId: "frm" });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const target = {} as PluginSurfaceTarget;
    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = harness.sidePanelDef!.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_race",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: makeMockSessionView("chat_race", target),
    });

    // Initial get-session-state (rev 2, primaryProfile="axiomatic") is now in flight.
    // Perform a fast mutation to model-conditional (rev 3)!
    const primarySelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Domain profile",
    )!;
    await (primarySelect.props.onChange as (v: string) => Promise<void>)("model-conditional");
    assert.equal(primarySelect.props.value, "model-conditional");

    // Now resolve the OLDER in-flight get-session-state (rev 2, axiomatic) — MUST BE IGNORED!
    staleSessionGate.resolve({} as SessionPedagogySnapshot);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      primarySelect.props.value,
      "model-conditional",
      "Stale get-session-state revision must never revert newer Side Panel state",
    );

    // Now test concurrent saving guards: start a slow set-session-config, AND start quickPathBrowseBtn!
    mutationOpsCalled.length = 0;
    const browseBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Browse",
    )!;
    const browsePromise = (browseBtn.props.onClick as () => Promise<void>)();

    holdSetSessionConfig = true;
    const slowSave = (primarySelect.props.onChange as (v: string) => Promise<void>)("applied-quant");
    assert.deepEqual(mutationOpsCalled, ["set-session-config"]);

    // While saving === true, fire EVERY other mutating handler + resolve desktopPicker!
    const folderSelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder / Course context",
    )!;
    const clearOverrideBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Reset to folder default",
    )!;
    const quickPathInput = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Attach material path",
    )!;
    const quickAddBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Add",
    )!;
    const topicTitleInput = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "New syllabus topic title",
    )!;
    const addTopicBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Add topic",
    )!;
    const removePathBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Remove",
    )!;
    const treeWidget = harness.widgetSnapshots.find((w) => !w.disposed && w.kind === "tree")!;

    (quickPathInput.props.onChange as (v: string) => void)("/courses/risk/concurrent.md");
    (topicTitleInput.props.onChange as (v: string) => void)("Concurrent Topic");

    await (folderSelect.props.onChange as (v: string) => Promise<void>)("");
    await (clearOverrideBtn.props.onClick as () => Promise<void>)();
    await (quickAddBtn.props.onClick as () => Promise<void>)();
    await (addTopicBtn.props.onClick as () => Promise<void>)();
    await (removePathBtn.props.onClick as () => Promise<void>)();
    await (treeWidget.props as unknown as PluginTreeProps).rows[0]!.selection!.onChange(true);

    // Resolve desktopPicker while saving === true -> must bail out without calling add-folder-path!
    pickerGate.resolve("/courses/risk/from-picker-while-saving");
    await browsePromise;

    assert.deepEqual(
      mutationOpsCalled,
      ["set-session-config"],
      "Zero concurrent mutations may execute while saving is active",
    );

    // Complete the slow save -> state settles cleanly to applied-quant.
    setSessionGate.resolve({} as SessionPedagogySnapshot);
    await slowSave;
    assert.equal(primarySelect.props.value, "applied-quant");

    if (typeof cleanupPanel === "function") cleanupPanel();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    if (prevLh === undefined) delete (globalThis as { lh?: unknown }).lh;
    else (globalThis as { lh?: unknown }).lh = prevLh;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("BLOCKING #3 regression: top-bar pill reflects edited/deleted host-bound folder live and discards stale out-of-order RPCs", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-pill-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    let pillRpcCallCount = 0;
    const delayedRpc1 = deferred<SessionPedagogySnapshot>();
    let interceptOutOfOrder = false;

    const harness = createFrontendHarness({
      dataDir,
      learning: {
        getSourceOrganization() {
          return {
            version: 1,
            folders: [{ id: "host-quant", name: "Quantitative Finance", parentId: null }],
            placements: {
              chat_host_pill: { folderId: "host-quant" },
            },
          };
        },
        getSession() {
          return { id: "chat_host_pill", messages: [] };
        },
      },
      callInterceptor(op, _input, invoke) {
        if (op === "get-session-state" && interceptOutOfOrder) {
          pillRpcCallCount += 1;
          const base = invoke() as SessionPedagogySnapshot;
          if (pillRpcCallCount === 1) {
            return delayedRpc1.promise.then(() => ({
              ...base,
              inferredFromProbe: { primaryProfile: "mechanistic" as const },
            }));
          }
          return {
            ...base,
            inferredFromProbe: { primaryProfile: "applied-quant" as const },
          };
        }
        return invoke();
      },
    });

    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "host-quant",
        name: "Quantitative Finance",
        pedagogy: {
          primaryProfile: "applied-quant",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "",
        attachedPaths: [],
        syllabusChecklist: [],
      },
    });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const topSlot = doc.createElement("div");
    const target = {} as PluginSurfaceTarget;
    const topSignal = new AbortController();
    const cleanupTop = harness.topBarDef!.mount(topSlot as unknown as HTMLElement, {
      signal: topSignal.signal,
      surfaceTarget: target,
      readContext: () => ({
        placement: "top-bar",
        surface: "session",
        sessionId: "chat_host_pill",
        kind: "teaching",
        surfaceTarget: target,
        view: makeMockSessionView("chat_host_pill", target),
      }),
    });

    await new Promise((r) => setTimeout(r, 15));
    const pillBtn = topSlot.children[0]!;
    assert.match(pillBtn.findText(), /Quantitat… · Quant·L4/);

    // Edit host-bound folder in backend (emits state-changed; pill does NOT re-call get-session-state).
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "host-quant",
        name: "Derivatives",
        pedagogy: {
          primaryProfile: "model-conditional",
          targetDepth: "L5",
          familiarityHint: "exam-polish",
        },
        instructions: "Updated",
        attachedPaths: [],
      },
    });
    assert.match(
      pillBtn.findText(),
      /Derivativ… · Econ·L5/,
      "Editing a host-bound folder must immediately update the top-bar pill via live state.folders",
    );

    // Delete host-bound folder -> pill must immediately revert to workspace default!
    harness.backendCall("delete-folder", { folderId: "host-quant" });
    assert.match(
      pillBtn.findText(),
      /Axiomatic · L4/,
      "Deleting a host-bound folder must immediately revert the top-bar pill without stale cache",
    );

    // Out-of-order get-session-state race on pill: set session to auto, fire two turn-settled events!
    harness.backendCall("set-session-config", {
      sessionId: "chat_host_pill",
      config: { primaryProfile: "auto", targetDepth: "L4", familiarityHint: "auto" },
    });
    interceptOutOfOrder = true;
    harness.fireAppEvent({ type: "turn-settled", chatId: "chat_host_pill" }); // RPC #1 (delayed: mechanistic)
    harness.fireAppEvent({ type: "turn-settled", chatId: "chat_host_pill" }); // RPC #2 (fast: applied-quant)
    await new Promise((r) => setTimeout(r, 15));
    assert.match(pillBtn.findText(), /Auto→Applied Quant · L4/);

    // Now resolve stale RPC #1 -> pillReqSeq MUST discard it!
    delayedRpc1.resolve({} as SessionPedagogySnapshot);
    await new Promise((r) => setTimeout(r, 15));
    assert.match(
      pillBtn.findText(),
      /Auto→Applied Quant · L4/,
      "Out-of-order stale get-session-state response must be discarded by pillReqSeq",
    );

    if (typeof cleanupTop === "function") cleanupTop();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("BLOCKING #4 regression: Settings editor typing does not thrash path buttons/widgets, save preserves concurrent Side Panel syllabus edits, and pickFolderBtn binds lh + checks activeDraft", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-settings-"));
  const dataDir = path.join(tempRoot, "data");
  const prevLh = (globalThis as { lh?: unknown }).lh;
  let pickerThis: unknown = null;
  const pendingPick = deferred<string | null>();
  const mockLh = {
    chooseAttachmentFolder(this: unknown) {
      pickerThis = this;
      return pendingPick.promise;
    },
  };
  (globalThis as { lh?: unknown }).lh = mockLh;

  try {
    const harness = createFrontendHarness({ dataDir });
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "frm-edit",
        name: "Financial Risk",
        pedagogy: {
          primaryProfile: "model-conditional",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Initial instructions.",
        attachedPaths: ["/courses/risk/syllabus.md", "/courses/risk/lectures"],
        syllabusChecklist: [
          { id: "dur", title: "Duration", attachedPaths: [], status: "queued" },
        ],
      },
    });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const settingsContainer = doc.createElement("div");
    const settingsSignal = new AbortController();
    const cleanupSettings = harness.settingsMount!(
      settingsContainer as unknown as HTMLElement,
      settingsSignal.signal,
    );

    // Open Edit for frm-edit.
    const editBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Edit",
    )!;
    (editBtn.props.onClick as () => void)();

    const pathRemoveButtonsBefore = harness.widgetSnapshots.filter(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Remove",
    );
    assert.equal(pathRemoveButtonsBefore.length, 2, "Editor should mount 2 attached-path Remove buttons");

    const folderNameInput = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "input" && w.props.label === "Folder name",
    )!;
    const folderInstructions = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "textarea" && w.props.label === "Custom course instructions",
    )!;
    const folderPrimary = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder domain profile",
    )!;
    const saveFolderBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Save folder",
    )!;
    const primaryUpdatesBefore = folderPrimary.updateCount;
    const saveUpdatesBefore = saveFolderBtn.updateCount;
    const totalWidgetsBeforeTyping = harness.widgetSnapshots.length;

    // Simulate multiple keystrokes in folderNameInput and folderInstructionsInput!
    for (const ch of ["Financial Risk 2", "Financial Risk 20", "Financial Risk 2026"]) {
      (folderNameInput.props.onChange as (v: string) => void)(ch);
    }
    for (const text of ["Check ", "Check basis ", "Check basis points carefully."]) {
      (folderInstructions.props.onChange as (v: string) => void)(text);
    }

    // Zero attached-path buttons disposed or recreated; zero unrelated widget updates!
    assert.equal(
      harness.widgetSnapshots.length,
      totalWidgetsBeforeTyping,
      "Typing in name/instructions must NOT mount new attached-path buttons or widgets",
    );
    for (const btn of pathRemoveButtonsBefore) {
      assert.equal(btn.disposed, false, "Existing attached-path Remove buttons must stay mounted while typing");
    }
    assert.equal(folderPrimary.updateCount, primaryUpdatesBefore, "Typing must not re-update unrelated selects");
    assert.equal(saveFolderBtn.updateCount, saveUpdatesBefore, "Typing must not re-update unrelated buttons");

    // Live preview reflects updated instructions immediately!
    const previewMd = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "markdown" && String(w.props.text).includes("Check basis points carefully."),
    );
    assert.ok(previewMd, "Editor live preview must reflect typed instructions");

    // While Settings editor stays open with its old snapshot, Side Panel mutates the folder's syllabusChecklist!
    harness.backendCall("cycle-syllabus-item-status", { folderId: "frm-edit", itemId: "dur" });
    harness.backendCall("upsert-syllabus-item", {
      folderId: "frm-edit",
      item: { id: "tail-risk", title: "Tail Risk & ES", attachedPaths: [], status: "queued" },
    });

    // Save edited folder in Settings — MUST omit syllabusChecklist and preserve Side Panel's edits!
    await (saveFolderBtn.props.onClick as () => Promise<void>)();
    const afterSave = harness.backendCall<PluginStateSnapshot>("get-state");
    const savedFolder = afterSave.folders["frm-edit"]!;
    assert.equal(savedFolder.name, "Financial Risk 2026");
    assert.equal(savedFolder.instructions, "Check basis points carefully.");
    assert.deepEqual(
      savedFolder.syllabusChecklist.map((i) => ({ id: i.id, status: i.status })),
      [
        { id: "dur", status: "active" },
        { id: "tail-risk", status: "queued" },
      ],
      "Saving edited folder in Settings must never overwrite concurrent Side Panel syllabus edits",
    );

    // Test pickFolderBtn: binds `this === window.lh` AND bails if draft closed/cancelled while picker is open!
    const newFolderBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "New folder context",
    )!;
    (newFolderBtn.props.onClick as () => void)();
    const browseBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Browse folder…",
    )!;
    const cancelBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Cancel",
    )!;

    const pickPromise = (browseBtn.props.onClick as () => Promise<void>)();
    assert.equal(pickerThis, mockLh, "Desktop folder picker must be invoked with `this === window.lh`");

    // Cancel and open a DIFFERENT draft before picker resolves!
    (cancelBtn.props.onClick as () => void)();
    (newFolderBtn.props.onClick as () => void)();
    pendingPick.resolve("/courses/risk/stale-picked-folder");
    await pickPromise;

    assert.doesNotMatch(
      settingsContainer.findText(),
      /stale-picked-folder/,
      "Stale desktop folder picker result must not mutate a different/new editor draft",
    );

    if (typeof cleanupSettings === "function") cleanupSettings();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    if (prevLh === undefined) delete (globalThis as { lh?: unknown }).lh;
    else (globalThis as { lh?: unknown }).lh = prevLh;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("BLOCKING #5 + memoization regression: mountTree resets on folder switch (colliding week-1 slug) and unbind (0 rows), and Assumptions/Paths avoid needless remounts", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-tree-reset-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const assumptionsMsg = [
      {
        id: "m1",
        role: "assistant",
        content: [
          {
            type: "text",
            text: "### Assumptions & Regime Box\n- Frictionless market\n- Constant rate",
          },
        ],
      },
    ];
    const harness = createFrontendHarness({
      dataDir,
      learning: {
        getSession(id: string) {
          return { id, messages: assumptionsMsg };
        },
      },
    });

    // Two distinct folders that BOTH have a colliding parent slug "week-1" with child topics!
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "course-a",
        name: "Course A",
        pedagogy: { primaryProfile: "model-conditional", targetDepth: "L4", familiarityHint: "auto" },
        instructions: "Course A rules",
        attachedPaths: ["/courses/a/notes.md"],
        syllabusChecklist: [
          { id: "week-1", title: "Week 1 (Course A)", attachedPaths: [], status: "active" },
          { id: "a-sub", title: "Subtopic A", parentId: "week-1", attachedPaths: [], status: "queued" },
        ],
      },
    });
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "course-b",
        name: "Course B",
        pedagogy: { primaryProfile: "applied-quant", targetDepth: "L4", familiarityHint: "auto" },
        instructions: "Course B rules",
        attachedPaths: ["/courses/b/labs.md"],
        syllabusChecklist: [
          { id: "week-1", title: "Week 1 (Course B)", attachedPaths: [], status: "queued" },
          { id: "b-sub", title: "Subtopic B", parentId: "week-1", attachedPaths: [], status: "queued" },
        ],
      },
    });
    harness.backendCall("bind-session-folder", { sessionId: "chat_switch", folderId: "course-a" });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const target = {} as PluginSurfaceTarget;
    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = harness.sidePanelDef!.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_switch",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: makeMockSessionView("chat_switch", target, assumptionsMsg),
    });
    await new Promise((r) => setTimeout(r, 15));

    const treeWidget = harness.widgetSnapshots.find((w) => !w.disposed && w.kind === "tree")!;
    const regimeMd = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "markdown" && String(w.props.text).includes("Frictionless market"),
    )!;
    const pathRemoveBtnA = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Remove",
    )!;
    assert.ok(regimeMd);
    assert.ok(pathRemoveBtnA);

    // Select "week-1" and collapse its disclosure in Course A.
    const titleBtnA = treeWidget.container.findAll((el) => el.className === "lh-dp-tree-title-btn")[0]!;
    titleBtnA.onclick?.();
    assert.match(panelContainer.findText(), /Selected: Week 1 \(Course A\)/);
    (treeWidget.props as unknown as PluginTreeProps).rows[0]!.disclosure!.onChange(false);
    assert.equal((treeWidget.props as unknown as PluginTreeProps).rows[0]!.disclosure?.expanded, false);
    assert.doesNotMatch(treeWidget.container.findText(), /Subtopic A/);

    // Cycle status of week-1 -> triggers full render() without changing paths or assumptions!
    await (treeWidget.props as unknown as PluginTreeProps).rows[0]!.selection!.onChange(true);
    assert.equal(regimeMd.disposed, false, "Assumptions mountMarkdown must NOT be disposed/remounted across renders");
    assert.equal(pathRemoveBtnA.disposed, false, "Unchanged panelPathList buttons must NOT be rebuilt across renders");

    // Switch directly from Course A -> Course B (both use colliding slug "week-1")!
    const folderSelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder / Course context",
    )!;
    await (folderSelect.props.onChange as (v: string) => Promise<void>)("course-b");

    const rowsB = (treeWidget.props as unknown as PluginTreeProps).rows;
    assert.equal(rowsB.length, 1);
    assert.equal(rowsB[0]!.key, "week-1");
    assert.equal(
      rowsB[0]!.disclosure?.expanded,
      true,
      "Colliding week-1 slug in Course B must start expanded (no leaked collapse state from Course A)",
    );
    assert.match(treeWidget.container.findText(), /Week 1 \(Course B\)/);
    assert.match(treeWidget.container.findText(), /Subtopic B/);
    assert.doesNotMatch(
      panelContainer.findText(),
      /Selected: Week 1/,
      "Colliding week-1 selectedId from Course A must not leak into Course B",
    );

    // Unbind folder completely -> mountTree MUST unmount all rows (0 slots) and clear panelPathList!
    await (folderSelect.props.onChange as (v: string) => Promise<void>)("");
    assert.equal((treeWidget.props as unknown as PluginTreeProps).rows.length, 0, "Unbinding must clear mountTree rows");
    assert.equal(treeWidget.treeMounts!.size, 0, "Unbinding must leave zero mounted tree slots in hidden DOM");
    const liveRemoveBtnsAfterUnbind = harness.widgetSnapshots.filter(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Remove",
    );
    assert.equal(liveRemoveBtnsAfterUnbind.length, 0, "Unbinding must dispose all panelPathList Remove buttons");

    if (typeof cleanupPanel === "function") cleanupPanel();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Pass-2 #1 regression: top-bar pill reflects newly configured host folder and explicit-override-then-unbind revert via snap.hostFolderId", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-host-pill-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const harness = createFrontendHarness({
      dataDir,
      learning: {
        getSourceOrganization() {
          return {
            version: 1,
            folders: [{ id: "host-fi", name: "Fixed Income", parentId: null }],
            placements: {
              chat_host_lifecycle: { folderId: "host-fi" },
            },
          };
        },
        getSession() {
          return { id: "chat_host_lifecycle", messages: [] };
        },
      },
    });

    // Host folder "host-fi" is NOT yet configured in state.folders when the pill mounts.
    const initialSnap = harness.backendCall<SessionPedagogySnapshot>("get-session-state", {
      sessionId: "chat_host_lifecycle",
    });
    assert.equal(initialSnap.folderId, null);
    assert.equal(initialSnap.bindingSource, "none");
    assert.equal(initialSnap.hostFolderId, "host-fi");

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const topSlot = doc.createElement("div");
    const target = {} as PluginSurfaceTarget;
    const topSignal = new AbortController();
    const cleanupTop = harness.topBarDef!.mount(topSlot as unknown as HTMLElement, {
      signal: topSignal.signal,
      surfaceTarget: target,
      readContext: () => ({
        placement: "top-bar",
        surface: "session",
        sessionId: "chat_host_lifecycle",
        kind: "teaching",
        surfaceTarget: target,
        view: makeMockSessionView("chat_host_lifecycle", target),
      }),
    });

    await new Promise((r) => setTimeout(r, 15));
    const pillBtn = topSlot.children[0]!;
    assert.match(pillBtn.findText(), /Axiomatic · L4/);

    // Configure the host folder later in Settings (emits state-changed -> updatePill without RPC).
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "host-fi",
        name: "Fixed Income",
        pedagogy: {
          primaryProfile: "model-conditional",
          targetDepth: "L4",
          familiarityHint: "working",
        },
        instructions: "Duration and convexity regime checks.",
        attachedPaths: [],
        syllabusChecklist: [],
      },
    });
    assert.match(
      pillBtn.findText(),
      /Fixed Inc… · Econ·L4/,
      "Configuring an unconfigured host folder must immediately update the top-bar pill via snap.hostFolderId",
    );

    // Explicitly bind to a different folder, then receive turn-settled & record-changed RPCs!
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "explicit-econ",
        name: "Econometrics",
        pedagogy: {
          primaryProfile: "applied-quant",
          targetDepth: "L5",
          familiarityHint: "exam-polish",
        },
        instructions: "",
        attachedPaths: [],
        syllabusChecklist: [],
      },
    });
    harness.backendCall("bind-session-folder", {
      sessionId: "chat_host_lifecycle",
      folderId: "explicit-econ",
    });
    assert.match(pillBtn.findText(), /Econometr… · Quant·L5/);

    const overriddenSnap = harness.backendCall<SessionPedagogySnapshot>("get-session-state", {
      sessionId: "chat_host_lifecycle",
    });
    assert.equal(overriddenSnap.bindingSource, "explicit");
    assert.equal(overriddenSnap.folderId, "explicit-econ");
    assert.equal(overriddenSnap.hostFolderId, "host-fi");

    harness.fireAppEvent({ type: "turn-settled", chatId: "chat_host_lifecycle" });
    harness.fireAppEvent({ type: "record-changed", chatId: "chat_host_lifecycle" });
    await new Promise((r) => setTimeout(r, 15));
    assert.match(pillBtn.findText(), /Econometr… · Quant·L5/);

    // Unbind explicit folder -> pill must IMMEDIATELY revert to the host folder via retained hostFolderId!
    harness.backendCall("bind-session-folder", {
      sessionId: "chat_host_lifecycle",
      folderId: null,
    });
    assert.match(
      pillBtn.findText(),
      /Fixed Inc… · Econ·L4/,
      "Unbinding an explicit folder after turn-settled/record-changed must immediately revert the top-bar pill to the host folder",
    );

    if (typeof cleanupTop === "function") cleanupTop();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Pass-2 #2 regression: Side Panel quickPathBrowseBtn aborts without mutating Folder B when sessionData.folderId switches while desktopPicker is pending", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-browse-switch-"));
  const dataDir = path.join(tempRoot, "data");
  const prevLh = (globalThis as { lh?: unknown }).lh;
  const pickerGate = deferred<string | null>();
  (globalThis as { lh?: unknown }).lh = {
    chooseAttachmentFolder: () => pickerGate.promise,
  };

  try {
    const addPathCalls: unknown[] = [];
    const harness = createFrontendHarness({
      dataDir,
      callInterceptor(op, input, invoke) {
        if (op === "add-folder-path") {
          addPathCalls.push(input);
        }
        return invoke();
      },
    });

    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "folder-a",
        name: "Folder A",
        pedagogy: { primaryProfile: "model-conditional", targetDepth: "L4", familiarityHint: "auto" },
        instructions: "",
        attachedPaths: ["/courses/a/init.md"],
        syllabusChecklist: [],
      },
    });
    harness.backendCall("upsert-folder", {
      folder: {
        folderId: "folder-b",
        name: "Folder B",
        pedagogy: { primaryProfile: "applied-quant", targetDepth: "L4", familiarityHint: "auto" },
        instructions: "",
        attachedPaths: ["/courses/b/init.md"],
        syllabusChecklist: [],
      },
    });
    harness.backendCall("bind-session-folder", { sessionId: "chat_browse_switch", folderId: "folder-a" });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const target = {} as PluginSurfaceTarget;
    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = harness.sidePanelDef!.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_browse_switch",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: makeMockSessionView("chat_browse_switch", target),
    });
    await new Promise((r) => setTimeout(r, 15));

    const browseBtn = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "button" && w.props.label === "Browse",
    )!;
    const folderSelect = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "select" && w.props.label === "Folder / Course context",
    )!;
    assert.equal(folderSelect.props.value, "folder-a");

    // Open desktopPicker while bound to Folder A (saving is false).
    const browsePromise = (browseBtn.props.onClick as () => Promise<void>)();

    // Switch active folder from Folder A to Folder B before desktopPicker resolves!
    await (folderSelect.props.onChange as (v: string) => Promise<void>)("folder-b");
    assert.equal(folderSelect.props.value, "folder-b");

    // Resolve desktopPicker -> MUST abort cleanly without mutating Folder B (or Folder A).
    pickerGate.resolve("/courses/a/picked-late.md");
    await browsePromise;

    assert.equal(
      addPathCalls.length,
      0,
      "quickPathBrowseBtn must abort without calling add-folder-path when folderId switched during desktopPicker()",
    );
    const finalState = harness.backendCall<PluginStateSnapshot>("get-state");
    assert.deepEqual(finalState.folders["folder-a"]!.attachedPaths, ["/courses/a/init.md"]);
    assert.deepEqual(finalState.folders["folder-b"]!.attachedPaths, ["/courses/b/init.md"]);

    if (typeof cleanupPanel === "function") cleanupPanel();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    if (prevLh === undefined) delete (globalThis as { lh?: unknown }).lh;
    else (globalThis as { lh?: unknown }).lh = prevLh;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Pass-2 #3 regression: auto primary + explicit secondary matching inferred primary deduplicates across formatCompactPillLabel, describeConfigHeader, and Side Panel Guardrails", async () => {
  const cfg = {
    primaryProfile: "auto" as const,
    secondaryProfile: "applied-quant" as const,
    targetDepth: "L4" as const,
    familiarityHint: "working" as const,
  };
  const inferred = { primaryProfile: "applied-quant" as const };

  // 1. formatCompactPillLabel (standalone and folder-prefixed, including when inferred carries another secondary)
  assert.equal(formatCompactPillLabel(cfg, inferred), "Auto→Applied Quant · L4");
  assert.equal(formatCompactPillLabel(cfg, inferred, "Quant Lab"), "Quant Lab · Quant·L4");
  assert.equal(
    formatCompactPillLabel(cfg, { primaryProfile: "applied-quant", secondaryProfile: "model-conditional" }),
    "Auto→Applied Quant · L4",
  );

  // 2. describeConfigHeader inside assemblePromptBundle (Teacher + Practice) matches body blending rule
  const bundle = assemblePromptBundle(cfg, { inferredFromProbe: inferred });
  assert.match(bundle.teacher!, /Active configuration: primary=auto \| inferred=applied-quant \| depth=L4/);
  assert.doesNotMatch(bundle.teacher!, /secondary=applied-quant/);
  assert.doesNotMatch(bundle.teacher!, /### Blending Rule/);
  assert.match(bundle.practice!, /Active configuration: primary=auto \| inferred=applied-quant \| depth=L4/);
  assert.doesNotMatch(bundle.practice!, /secondary=applied-quant/);
  assert.doesNotMatch(bundle.practice!, /### Blending Rule/);

  // 3. Live Side Panel Guardrails checklist, profile badge, and top-bar pill
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-dedup-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    const probeMessages = [
      {
        id: "m_probe",
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call_probe_dedup",
            name: "probe_done",
            arguments: {
              assessment: {
                strands: [{ strand: "numerics", assessment: "ready" }],
                summary:
                  "Domain Pedagogy Recommendation: primaryProfile=applied-quant, secondaryProfile=none — Quantitative engineering problem.",
              },
            },
          },
        ],
      },
    ];

    const harness = createFrontendHarness({
      dataDir,
      learning: {
        getSession() {
          return { id: "chat_dedup", messages: probeMessages };
        },
      },
    });

    harness.backendCall("set-session-config", {
      sessionId: "chat_dedup",
      config: cfg,
    });

    const disposeFrontend = await activateFrontend(harness.frontendCtx);
    const doc = new MockDocument();
    const target = {} as PluginSurfaceTarget;
    const panelContainer = doc.createElement("div");
    const panelSignal = new AbortController();
    const cleanupPanel = harness.sidePanelDef!.mount(panelContainer as unknown as HTMLElement, {
      surface: "session",
      sessionId: "chat_dedup",
      kind: "teaching",
      surfaceTarget: target,
      signal: panelSignal.signal,
      view: makeMockSessionView("chat_dedup", target, probeMessages),
    });

    const topSlot = doc.createElement("div");
    const topSignal = new AbortController();
    const cleanupTop = harness.topBarDef!.mount(topSlot as unknown as HTMLElement, {
      signal: topSignal.signal,
      surfaceTarget: target,
      readContext: () => ({
        placement: "top-bar",
        surface: "session",
        sessionId: "chat_dedup",
        kind: "teaching",
        surfaceTarget: target,
        view: makeMockSessionView("chat_dedup", target, probeMessages),
      }),
    });

    await new Promise((r) => setTimeout(r, 15));

    const checklistEl = panelContainer.findAll((el) => el.className === "lh-dp-checklist")[0]!;
    const checklistItems = checklistEl.children.map((li) => li.textContent);
    assert.equal(
      checklistItems.some((item) => item.startsWith("Blend (")),
      false,
      "Side Panel Guardrails must NOT append a duplicate Blend item when explicit secondary matches inferred primary",
    );
    assert.equal(checklistItems.length, 4);

    const profileBadge = harness.widgetSnapshots.find(
      (w) => !w.disposed && w.kind === "badge" && String(w.props.text).includes("Applied Quant"),
    )!;
    assert.equal(profileBadge.props.text, "Auto→Applied Quant · L4");
    assert.equal(topSlot.children[0]!.findText(), "Auto→Applied Quant · L4");

    if (typeof cleanupTop === "function") cleanupTop();
    if (typeof cleanupPanel === "function") cleanupPanel();
    disposeFrontend();
    harness.disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
