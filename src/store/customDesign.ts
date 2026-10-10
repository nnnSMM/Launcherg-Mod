import { derived, get, writable } from "svelte/store";
import { parseDesignPack, type DesignPack } from "@/lib/designPack";
import { extensionCss } from "@/lib/extensionRuntime";
import { titlebarMarkup } from "@/lib/designTitlebar";
import { extensionNativeView, extensionEditorRecovery } from "./extensionView";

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
const renderingEnabled = writable(false);
export const customDesignState = { subscribe: saved.subscribe };
export const designStudioDraft = writable<{ request: string; definition: string } | null>(null);
export const effectiveCustomDesign = derived([saved, renderingEnabled], ([current, enabled]) => enabled && current.active ? current.pack : null);
function persist(value: SavedDesign) {
  localStorage.setItem(CUSTOM_DESIGN_KEY, JSON.stringify(value));
  saved.set(value);
}
export const customDesign = {
  setRenderingEnabled: renderingEnabled.set,
  apply(pack: DesignPack) {
    const checked = parseDesignPack(JSON.stringify(pack));
    extensionCss(checked.extension.css);
    if (checked.titlebar) titlebarMarkup(checked.titlebar);
    const current = get(saved);
    const previous = current.pack && JSON.stringify(checked) === JSON.stringify(current.pack) ? current.previous : current.pack;
    persist({ active: true, pack: checked, previous });
    extensionNativeView.set(false);
    extensionEditorRecovery.set(false);
  },
  activate() {
    const current = get(saved);
    if (!current.pack) return;
    persist({ ...current, active: true });
    extensionNativeView.set(false);
  },
  deactivate() {
    const current = get(saved);
    if (current.active) persist({ ...current, active: false });
  },
  restorePrevious() {
    const current = get(saved);
    if (!current.previous) return;
    persist({ active: true, pack: current.previous, previous: current.pack });
    extensionNativeView.set(false);
  },
};
