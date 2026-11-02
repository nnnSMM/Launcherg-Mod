import { derived, get, writable } from "svelte/store";
import { parseDesignPack, type DesignPack, type DesignPalette } from "@/lib/designPack";
import { extensionCss } from "@/lib/extensionRuntime";
import { titlebarMarkup } from "@/lib/designTitlebar";
import { scopedSurfaceCss, scopedTooltipCss } from "@/lib/designSurfaceStyles";
import { designSamples, legacyDesignSamples, previousDesignSamples, previousSurfaceDesignSamples, previousTitlebarDesignSamples, previousScreenshotDesignSamples, previousCompactDesignSamples, previousRailDesignSamples, previousRailIconDesignSamples, previousRailSpacingDesignSamples, previousFolioRailSamples, previousFolioChromeSamples, previousFolioUnifiedSamples, previousFolioSlimSamples, previousFolioSamples, previousOrbitSamples, previousToolOrderSamples, previousTrayMenuSamples } from "@/lib/designSamples";
import { extensionNativeView, extensionEditorRecovery } from "./extensionView";

export const CUSTOM_DESIGN_KEY = "ai-extension-pack-v1";
type SavedDesign = { active: boolean; pack: DesignPack | null; previous: DesignPack | null };
type DesignStorage = SavedDesign & { designs: DesignPack[]; hiddenSamples: string[] };
const MAX_STORAGE_LENGTH = 4 * 1024 * 1024;
const empty: DesignStorage = { active: false, pack: null, previous: null, designs: [], hiddenSamples: [] };
function validate(pack: unknown): DesignPack {
  const checked = parseDesignPack(JSON.stringify(pack));
  extensionCss(checked.extension.css);
  if (checked.titlebar) titlebarMarkup(checked.titlebar);
  for (const [surface, css] of Object.entries(checked.surfaces ?? {})) (surface === "tooltip" ? scopedTooltipCss : scopedSurfaceCss)(css);
  return checked;
}
function appendDesign(designs: DesignPack[], pack: DesignPack | null): DesignPack[] {
  if (!pack || designs.some(design => JSON.stringify(design) === JSON.stringify(pack))) return designs;
  return [...designs, pack];
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function upgradeBuiltin(pack: DesignPack): DesignPack {
  const previous = canonical(pack);
  const trayIndex = previousTrayMenuSamples.findIndex(sample => canonical(sample) === previous);
  if (trayIndex >= 0) return designSamples[trayIndex];
  const toolOrderIndex = previousToolOrderSamples.findIndex(sample => canonical(sample) === previous);
  if (toolOrderIndex >= 0) return designSamples[toolOrderIndex];
  const slimIndex = previousFolioSlimSamples.findIndex(sample => canonical(sample) === previous);
  if (slimIndex >= 0) return designSamples[slimIndex];
  const unifiedIndex = previousFolioUnifiedSamples.findIndex(sample => canonical(sample) === previous);
  if (unifiedIndex >= 0) return designSamples[unifiedIndex];
  const folioChromeIndex = previousFolioChromeSamples.findIndex(sample => canonical(sample) === previous);
  if (folioChromeIndex >= 0) return designSamples[folioChromeIndex];
  const folioRailIndex = previousFolioRailSamples.findIndex(sample => canonical(sample) === previous);
  if (folioRailIndex >= 0) return designSamples[folioRailIndex];
  const railSpacingIndex = previousRailSpacingDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (railSpacingIndex >= 0) return designSamples[railSpacingIndex];
  const railIconIndex = previousRailIconDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (railIconIndex >= 0) return designSamples[railIconIndex];
  const railIndex = previousRailDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (railIndex >= 0) return designSamples[railIndex];
  const compactIndex = previousCompactDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (compactIndex >= 0) return designSamples[compactIndex];
  const screenshotIndex = previousScreenshotDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (screenshotIndex >= 0) return designSamples[screenshotIndex];
  const titlebarIndex = previousTitlebarDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (titlebarIndex >= 0) return designSamples[titlebarIndex];
  const surfaceIndex = previousSurfaceDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (surfaceIndex >= 0) return designSamples[surfaceIndex];
  if (previousOrbitSamples.some(sample => canonical(sample) === previous)) return designSamples[0];
  if (previousFolioSamples.some(sample => canonical(sample) === previous)) return designSamples[1];
  const oldIndex = previousDesignSamples.findIndex(sample => canonical(sample) === previous);
  if (oldIndex >= 0) return designSamples[oldIndex];
  const index = legacyDesignSamples.findIndex(sample => canonical(sample) === previous);
  return index < 0 ? pack : designSamples[index];
}
function restore(): DesignStorage {
  try {
    const text = localStorage.getItem(CUSTOM_DESIGN_KEY);
    if (!text || text.length > MAX_STORAGE_LENGTH) return empty;
    const value = JSON.parse(text);
    if (typeof value?.active !== "boolean") return empty;
    let pack: DesignPack | null = null;
    try { if (value.pack !== null) pack = upgradeBuiltin(validate(value.pack)); } catch { /* Keep the catalog available when the selected design is damaged. */ }
    let previous: DesignPack | null = null;
    if (value.previous !== null) {
      try { previous = upgradeBuiltin(validate(value.previous)); } catch { /* Keep a valid current design when only its history is damaged. */ }
    }
    let designs: DesignPack[] = [];
    if (Array.isArray(value.designs)) {
      for (const design of value.designs) {
        try { designs = appendDesign(designs, upgradeBuiltin(validate(design))); } catch { /* One damaged entry must not hide other saved designs. */ }
      }
    }
    designs = appendDesign(appendDesign(designs, pack), previous);
    const hiddenSamples = Array.isArray(value.hiddenSamples)
      ? [...new Set<string>(value.hiddenSamples.filter((id: unknown) => typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id)))] : [];
    return { active: value.active && pack !== null, pack, previous, designs, hiddenSamples };
  } catch { return empty; }
}
const saved = writable<DesignStorage>(restore());
const renderingEnabled = writable(false);
export const customDesignState = derived(saved, ({ active, pack, previous }): SavedDesign => ({ active, pack, previous }));
export const savedDesigns = derived(saved, current => current.designs);
export const hiddenDesignSamples = derived(saved, current => current.hiddenSamples);
export type DesignRequestColors = Record<"dark" | "light", Pick<DesignPalette, "background" | "surface" | "raised" | "accent">>;
export type DesignColorRequest = { kind: "single"; mode: "dark" | "light"; color: string } | { kind: "detailed"; colors: DesignRequestColors };
export const designStudioDraft = writable<{ request: string; definition: string; reference?: string; mode?: "list" | "import" | "request"; colorRequest?: DesignColorRequest | null } | null>(null);
export const effectiveCustomDesign = derived([saved, renderingEnabled], ([current, enabled]) => enabled && current.active ? current.pack : null);
function persist(value: DesignStorage) {
  const text = JSON.stringify(value);
  if (text.length > MAX_STORAGE_LENGTH) throw new Error("デザインの保存容量が不足しています。");
  localStorage.setItem(CUSTOM_DESIGN_KEY, text);
  saved.set(value);
}
function resumeRendering() {
  extensionNativeView.set(false);
  extensionEditorRecovery.set(false);
}
export const customDesign = {
  syncFromStorage() { saved.set(restore()); },
  setRenderingEnabled: renderingEnabled.set,
  add(pack: DesignPack, sampleId?: string) {
    const checked = validate(pack), current = get(saved);
    persist({ ...current, designs: appendDesign(current.designs, checked), hiddenSamples: current.hiddenSamples.filter(id => id !== sampleId) });
  },
  remove(pack: DesignPack, sampleId?: string) {
    const current = get(saved), json = JSON.stringify(pack);
    const matches = (candidate: DesignPack | null) => candidate !== null && JSON.stringify(candidate) === json;
    const removingCurrent = matches(current.pack);
    persist({ ...current,
      active: removingCurrent ? false : current.active,
      pack: removingCurrent ? null : current.pack,
      previous: matches(current.previous) ? null : current.previous,
      designs: current.designs.filter(design => !matches(design)),
      hiddenSamples: sampleId ? [...new Set([...current.hiddenSamples, sampleId])] : current.hiddenSamples,
    });
    if (removingCurrent && current.active) resumeRendering();
  },
  useDefault() {
    const current = get(saved);
    persist({ ...current, active: false });
    resumeRendering();
  },
  apply(pack: DesignPack) {
    const checked = validate(pack);
    const current = get(saved);
    const previous = current.pack && JSON.stringify(checked) === JSON.stringify(current.pack) ? current.previous : current.pack;
    persist({ ...current, active: true, pack: checked, previous, designs: appendDesign(current.designs, checked) });
    resumeRendering();
  },
  activate() {
    const current = get(saved);
    if (!current.pack) return;
    persist({ ...current, active: true });
    resumeRendering();
  },
  deactivate() {
    const current = get(saved);
    if (current.active) persist({ ...current, active: false });
  },
  restorePrevious() {
    const current = get(saved);
    if (!current.previous) return;
    persist({ ...current, active: true, pack: current.previous, previous: current.pack });
    resumeRendering();
  },
};
