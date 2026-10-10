import { derived, get, writable } from "svelte/store";
import { parseDesignPack, type DesignPack, type DesignExtension } from "@/lib/designPack";
import { extensionNativeView } from "./extensionView";

export const CUSTOM_DESIGN_KEY = "ai-extension-pack-v1";
type SavedDesign = { active: boolean; pack: DesignPack | null; previous: DesignPack | null };
const empty: SavedDesign = { active: false, pack: null, previous: null };
function restore(): SavedDesign {
  try {
    const text = localStorage.getItem(CUSTOM_DESIGN_KEY);
    if (!text || text.length > 150000) return empty;
    const value = JSON.parse(text);
    if (typeof value?.active !== "boolean") return empty;
    const pack = value.pack === null ? null : parseDesignPack(JSON.stringify(value.pack));
    let previous: DesignPack | null = null;
    if (value.previous !== null) {
      try { previous = parseDesignPack(JSON.stringify(value.previous)); } catch { /* Keep a valid current design when only its history is damaged. */ }
    }
    return { active: value.active, pack, previous };
  } catch { return empty; }
}
const saved = writable<SavedDesign>(restore());
const preview = writable<DesignPack | null>(null);
const renderingEnabled = writable(false);
export const customDesignState = { subscribe: saved.subscribe };
export const previewDesign = { subscribe: preview.subscribe };
export const previewReadiness = writable<"unchecked" | "ready" | "failed">("unchecked");
export const designStudioDraft = writable<{ request: string; definition: string } | null>(null);
export const effectiveCustomDesign = derived([saved, preview, renderingEnabled], ([current, draft, enabled]) => enabled ? draft ?? (current.active ? current.pack : null) : null);
function persist(value: SavedDesign) {
  // Keep the current design and preview intact if the write fails.
  localStorage.setItem(CUSTOM_DESIGN_KEY, JSON.stringify(value));
  saved.set(value);
}
export const customDesign = {
  setRenderingEnabled: renderingEnabled.set,
  preview(pack: DesignPack) { const checked = parseDesignPack(JSON.stringify(pack)); previewReadiness.set("unchecked"); preview.set(checked); extensionNativeView.set(false); },
  reportPreviewStatus(extension: DesignExtension, status: "unchecked" | "ready" | "failed") { if (get(preview)?.extension === extension) previewReadiness.set(status); },
  cancelPreview() { preview.set(null); previewReadiness.set("unchecked"); },
  savePreview() {
    const pack = get(preview);
    if (!pack || get(previewReadiness) !== "ready") return;
    const current = get(saved);
    persist({ active: true, pack, previous: current.pack });
    preview.set(null);
    previewReadiness.set("unchecked");
  },
  activate() {
    const current = get(saved);
    if (!current.pack) return;
    persist({ ...current, active: true });
    extensionNativeView.set(false);
    preview.set(null);
    previewReadiness.set("unchecked");
  },
  deactivate() {
    const current = get(saved);
    if (current.active) persist({ ...current, active: false });
    preview.set(null);
    previewReadiness.set("unchecked");
  },
  restorePrevious() {
    const current = get(saved);
    if (!current.previous) return;
    persist({ active: true, pack: current.previous, previous: current.pack });
    extensionNativeView.set(false);
    preview.set(null);
    previewReadiness.set("unchecked");
  },
};
