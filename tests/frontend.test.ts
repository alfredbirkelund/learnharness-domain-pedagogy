import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginAction,
  PluginActionPlacement,
  PluginFrontendContext,
  PluginRegisteredSidePanel,
  PluginSurfaceTarget,
  PluginTopBarItem,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { activate as activateFrontend } from "../src/main.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

class MockElement {
  readonly tagName: string;
  readonly ownerDocument: MockDocument;
  className = "";
  textContent = "";
  title = "";
  type = "";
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
}

class MockDocument {
  createElement(tag: string) {
    return new MockElement(tag, this);
  }
}

test("frontend activates cleanly, mounts settings, top-bar pill, and side panel, and updates backend via RPC", async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-dp-frontend-"));
  const dataDir = path.join(tempRoot, "data");
  try {
    // Wire real backend in-process!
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
    const widgetSnapshots: { kind: string; props: Record<string, unknown> }[] = [];

    const makeWidget = (kind: string, initial: Record<string, unknown>) => {
      const record = { kind, props: { ...initial } };
      widgetSnapshots.push(record);
      return {
        update(patch: Record<string, unknown>) {
          record.props = { ...record.props, ...patch };
        },
        focus() {},
        dispose() {},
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
        mountBadge: (_c: unknown, p: Record<string, unknown>) => makeWidget("badge", p),
        mountButton: (_c: unknown, p: Record<string, unknown>) => makeWidget("button", p),
        mountSettingsRows: (_c: unknown, p: Record<string, unknown>) => makeWidget("settingsRows", p),
        mountSegmentedControl: (_c: unknown, p: Record<string, unknown>) => makeWidget("segmented", p),
        mountSelect: (_c: unknown, p: Record<string, unknown>) => makeWidget("select", p),
        mountDisclosure: (_c: unknown, p: Record<string, unknown>) => makeWidget("disclosure", p),
        mountMarkdown: (_c: unknown, p: Record<string, unknown>) => makeWidget("markdown", p),
      },
    } as unknown as PluginFrontendContext;

    const disposeFrontend = await activateFrontend(frontendCtx);

    assert.ok(settingsMount, "Settings must be registered");
    assert.ok(sidePanelDef, "Side panel must be registered");
    assert.ok(actionDef, "Open-pedagogy action must be registered");
    assert.ok(topBarDef, "Top-bar pill item must be registered");
    assert.equal(placements.length, 0, "Should not duplicate top-bar action when registerTopBarItem is used");

    // Mount top-bar pill and click it to open side panel with exact surfaceTarget.
    const doc = new MockDocument();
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

    // Mount session Side Panel and change profile to model-conditional via the controlled select widget!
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

    // Wait for initial get-session-state RPC to settle.
    await new Promise((r) => setTimeout(r, 15));

    // Verify Assumptions & Regime Box rendered through host mountMarkdown.
    const regimeMd = widgetSnapshots.find(
      (w) => w.kind === "markdown" && String(w.props.text).includes("Option-free bond"),
    );
    assert.ok(regimeMd, "Live Assumptions & Regime Box should render via mountMarkdown");

    // Simulate user selecting Model-Conditional in the Side Panel dropdown.
    const primarySelect = widgetSnapshots.find(
      (w) => w.kind === "select" && w.props.label === "Domain profile",
    );
    assert.ok(primarySelect);
    await (primarySelect.props.onChange as (val: string) => Promise<void>)("model-conditional");

    // Backend instructions and top-bar pill both reflect the new override immediately!
    assert.equal(registeredInstructions.size, 3);
    assert.match(pillBtn.findText(), /Econ & Model · L4/);

    // Mount Settings and verify settingsRows + preview mount cleanly.
    const settingsContainer = doc.createElement("div");
    const settingsSignal = new AbortController();
    const cleanupSettings = settingsMount(settingsContainer as unknown as HTMLElement, settingsSignal.signal);
    assert.ok(widgetSnapshots.some((w) => w.kind === "settingsRows"));

    if (typeof cleanupSettings === "function") cleanupSettings();
    if (typeof cleanupPanel === "function") cleanupPanel();
    if (typeof cleanupTop === "function") cleanupTop();
    disposeFrontend();
    disposeBackend();
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
