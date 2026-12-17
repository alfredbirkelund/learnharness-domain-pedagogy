import type {
  PluginTreeColumn,
  PluginTreeProps,
  PluginTreeRow,
  PluginUiContent,
} from "learnharness-plugin-api";
import { SYLLABUS_STATUS_META, type SyllabusItem } from "./contract.ts";

export interface SyllabusTreeCallbacks {
  onCycleStatus(itemId: string): void | Promise<void>;
  onRemove(itemId: string): void | Promise<void>;
  onSelect?(itemId: string): void;
  onExpandChange?(): void;
}

export function pathBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : filePath;
}

export const SYLLABUS_TREE_COLUMNS: readonly PluginTreeColumn[] = Object.freeze([
  { key: "status", header: "Status", width: 72, align: "right" },
  { key: "remove", header: "", width: 28, align: "right" },
]);

interface RowSlotState {
  item: SyllabusItem;
  selected: boolean;
  disabled: boolean;
  readonly content: PluginUiContent;
  readonly statusCell: PluginUiContent;
  readonly removeCell: PluginUiContent;
  syncDom(): void;
}

/** Controlled syllabus tree adapter conforming strictly to LearnHarness's `PluginTreeProps`
 * contract (`docs/plugin-tree-contract.md`):
 * - Globally unique occurrence keys (`item.id`)
 * - Stable `PluginUiContent` mount-function identities across `update()` calls
 * - Controlled `disclosure` expansion and `selection` (Space toggles/cycles status via host nav)
 * - Strict `textContent`-only DOM construction (zero `innerHTML`). */
export class SyllabusTreeController {
  private readonly callbacks: SyllabusTreeCallbacks;
  private readonly expandedIds = new Set<string>();
  private readonly knownParents = new Set<string>();
  private readonly slots = new Map<string, RowSlotState>();
  private selectedId: string | null = null;

  constructor(callbacks: SyllabusTreeCallbacks) {
    this.callbacks = callbacks;
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  setSelectedId(id: string | null): void {
    this.selectedId = id;
  }

  getExpandedIds(): string[] {
    return [...this.expandedIds];
  }

  isExpanded(id: string): boolean {
    return this.expandedIds.has(id);
  }

  setExpanded(id: string, expanded: boolean): void {
    if (expanded) this.expandedIds.add(id);
    else this.expandedIds.delete(id);
  }

  private getOrCreateSlot(item: SyllabusItem, disabled: boolean): RowSlotState {
    const existing = this.slots.get(item.id);
    if (existing) {
      existing.item = item;
      existing.selected = this.selectedId === item.id;
      existing.disabled = disabled;
      existing.syncDom();
      return existing;
    }

    let contentRoot: HTMLElement | null = null;
    let titleBtn: HTMLButtonElement | null = null;
    let pathsWrap: HTMLElement | null = null;
    let notesEl: HTMLElement | null = null;
    let statusBtn: HTMLButtonElement | null = null;
    let removeBtn: HTMLButtonElement | null = null;

    const entry: RowSlotState = {
      item,
      selected: this.selectedId === item.id,
      disabled,
      syncDom() {
        const current = entry.item;
        const meta = SYLLABUS_STATUS_META[current.status];
        if (contentRoot) {
          contentRoot.dataset.selected = entry.selected ? "true" : "false";
          contentRoot.dataset.status = current.status;
        }
        if (titleBtn) {
          titleBtn.textContent = current.title;
          titleBtn.title = current.notes ? `${current.title} — ${current.notes}` : current.title;
          titleBtn.setAttribute("aria-pressed", entry.selected ? "true" : "false");
        }
        if (pathsWrap) {
          const doc = pathsWrap.ownerDocument;
          pathsWrap.replaceChildren();
          pathsWrap.hidden = current.attachedPaths.length === 0;
          for (const filePath of current.attachedPaths) {
            const pill = doc.createElement("span");
            pill.className = "lh-dp-path-chip";
            pill.textContent = pathBasename(filePath);
            pill.title = filePath;
            pathsWrap.append(pill);
          }
        }
        if (notesEl) {
          notesEl.hidden = !current.notes;
          notesEl.textContent = current.notes ?? "";
        }
        if (statusBtn) {
          statusBtn.textContent = meta.label;
          statusBtn.dataset.status = current.status;
          statusBtn.disabled = entry.disabled;
          statusBtn.title = `Status: ${meta.label}. Click to cycle Queued → Active → Done.`;
          statusBtn.setAttribute(
            "aria-label",
            `Cycle status for ${current.title} (currently ${meta.label})`,
          );
        }
        if (removeBtn) {
          removeBtn.disabled = entry.disabled;
          removeBtn.setAttribute("aria-label", `Remove syllabus topic ${current.title}`);
        }
      },
      content: (container, signal) => {
        if (signal.aborted) return;
        const doc = container.ownerDocument;
        const wrap = doc.createElement("div");
        wrap.className = "lh-dp-tree-topic";

        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "lh-dp-tree-title-btn";
        const onSelect = () => {
          if (signal.aborted) return;
          this.selectedId = entry.item.id;
          for (const slot of this.slots.values()) {
            slot.selected = slot.item.id === this.selectedId;
            slot.syncDom();
          }
          this.callbacks.onSelect?.(entry.item.id);
        };
        btn.onclick = onSelect;

        const chips = doc.createElement("div");
        chips.className = "lh-dp-tree-chips";

        const notes = doc.createElement("div");
        notes.className = "lh-dp-tree-notes";

        wrap.append(btn, chips, notes);
        container.append(wrap);

        contentRoot = wrap;
        titleBtn = btn;
        pathsWrap = chips;
        notesEl = notes;
        entry.syncDom();

        return () => {
          btn.onclick = null;
          if (contentRoot === wrap) contentRoot = null;
          if (titleBtn === btn) titleBtn = null;
          if (pathsWrap === chips) pathsWrap = null;
          if (notesEl === notes) notesEl = null;
          wrap.remove();
        };
      },
      statusCell: (container, signal) => {
        if (signal.aborted) return;
        const doc = container.ownerDocument;
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "lh-dp-status-pill";
        btn.onclick = () => {
          if (signal.aborted || entry.disabled) return;
          void this.callbacks.onCycleStatus(entry.item.id);
        };
        container.append(btn);
        statusBtn = btn;
        entry.syncDom();

        return () => {
          btn.onclick = null;
          if (statusBtn === btn) statusBtn = null;
          btn.remove();
        };
      },
      removeCell: (container, signal) => {
        if (signal.aborted) return;
        const doc = container.ownerDocument;
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "lh-dp-icon-remove";
        btn.textContent = "×";
        btn.title = "Remove topic";
        btn.onclick = () => {
          if (signal.aborted || entry.disabled) return;
          void this.callbacks.onRemove(entry.item.id);
        };
        container.append(btn);
        removeBtn = btn;
        entry.syncDom();

        return () => {
          btn.onclick = null;
          if (removeBtn === btn) removeBtn = null;
          btn.remove();
        };
      },
    };

    this.slots.set(item.id, entry);
    return entry;
  }

  buildTreeProps(items: readonly SyllabusItem[], disabled = false): PluginTreeProps {
    const liveIds = new Set(items.map((item) => item.id));
    for (const id of [...this.slots.keys()]) {
      if (!liveIds.has(id)) {
        this.slots.delete(id);
        this.expandedIds.delete(id);
        this.knownParents.delete(id);
      }
    }
    if (this.selectedId && !liveIds.has(this.selectedId)) {
      this.selectedId = null;
    }

    const childrenByParent = new Map<string | null, SyllabusItem[]>();
    for (const item of items) {
      const parentKey = item.parentId && liveIds.has(item.parentId) ? item.parentId : null;
      const list = childrenByParent.get(parentKey) ?? [];
      list.push(item);
      childrenByParent.set(parentKey, list);
    }

    const buildRows = (parentKey: string | null): PluginTreeRow[] => {
      const list = childrenByParent.get(parentKey) ?? [];
      return list.map((item) => {
        const slot = this.getOrCreateSlot(item, disabled);
        const childItems = childrenByParent.get(item.id) ?? [];
        if (childItems.length > 0 && !this.knownParents.has(item.id)) {
          this.knownParents.add(item.id);
          this.expandedIds.add(item.id);
        }

        const row: PluginTreeRow = {
          key: item.id,
          content: slot.content,
          cells: {
            status: slot.statusCell,
            remove: slot.removeCell,
          },
          selection: {
            label: `Cycle status for ${item.title}`,
            checked: item.status === "done",
            indeterminate: item.status === "active",
            disabled,
            onChange: () => this.callbacks.onCycleStatus(item.id),
          },
          ...(childItems.length > 0
            ? {
                disclosure: {
                  label: `Toggle ${item.title}`,
                  expanded: this.expandedIds.has(item.id),
                  onChange: (expanded) => {
                    this.setExpanded(item.id, expanded);
                    this.callbacks.onExpandChange?.();
                  },
                },
                children: buildRows(item.id),
              }
            : {}),
        };
        return row;
      });
    };

    return {
      label: "Syllabus checklist",
      header: "Topic",
      columns: SYLLABUS_TREE_COLUMNS,
      rows: buildRows(null),
    };
  }

  reset(): void {
    this.slots.clear();
    this.expandedIds.clear();
    this.knownParents.clear();
    this.selectedId = null;
  }

  dispose(): void {
    this.reset();
  }
}
