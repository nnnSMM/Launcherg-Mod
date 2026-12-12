import { derived, get, writable } from "svelte/store";
import { type DesignPack, type DesignPalette } from "@/lib/designPack";
import { validateDesignPack } from "@/lib/validateDesignPack";
import { designSamples, legacyDesignSamples, previousDesignSamples, previousSurfaceDesignSamples, previousTitlebarDesignSamples, previousScreenshotDesignSamples, previousCompactDesignSamples, previousRailDesignSamples, previousRailIconDesignSamples, previousRailSpacingDesignSamples, previousFolioRailSamples, previousFolioChromeSamples, previousFolioUnifiedSamples, previousFolioSlimSamples, previousFolioSamples, previousOrbitSamples, previousToolOrderSamples, previousTrayMenuSamples } from "@/lib/designSamples";
import { extensionNativeView, extensionEditorRecovery } from "./extensionView";

export const CUSTOM_DESIGN_KEY = "ai-extension-pack-v1";
type SavedDesign = { active: boolean; pack: DesignPack | null; previous: DesignPack | null };
type DesignStorage = SavedDesign & { designs: DesignPack[]; hiddenSamples: string[] };
const MAX_STORAGE_LENGTH = 4 * 1024 * 1024;
const empty: DesignStorage = { active: false, pack: null, previous: null, designs: [], hiddenSamples: [] };
function validate(pack: unknown): DesignPack {
  return validateDesignPack(JSON.stringify(pack));
}
function appendDesign(designs: DesignPack[], pack: DesignPack): DesignPack[] {
  const json = JSON.stringify(pack);
  return designs.some(design => JSON.stringify(design) === json) ? designs : [...designs, pack];
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
const builtinRevisions = [
  previousTrayMenuSamples, previousToolOrderSamples, previousFolioSlimSamples, previousFolioUnifiedSamples,
  previousFolioChromeSamples, previousFolioRailSamples, previousRailSpacingDesignSamples, previousRailIconDesignSamples,
  previousRailDesignSamples, previousCompactDesignSamples, previousScreenshotDesignSamples, previousTitlebarDesignSamples,
  previousSurfaceDesignSamples, previousOrbitSamples, previousFolioSamples, previousDesignSamples, legacyDesignSamples,
].flat();
function upgradeBuiltin(pack: DesignPack): DesignPack {
  // Most saved designs are already current or custom. Only canonicalize plausible matches.
  let key: string | undefined;
  const matches = builtinRevisions.some(sample =>
    sample.name === pack.name && sample.surfaces?.trayMenu === pack.surfaces?.trayMenu &&
    sample.titlebar?.css === pack.titlebar?.css && sample.extension.css === pack.extension.css &&
    canonical(sample) === (key ??= canonical(pack)),
  );
  return matches ? designSamples.find(sample => sample.extension.id === pack.extension.id) ?? pack : pack;
}
function restorePack(value: unknown) {
  try { return value === null ? null : upgradeBuiltin(validate(value)); }
  catch { return null; } // A damaged entry must not hide other saved designs.
}
function restore(): DesignStorage {
  try {
    const text = localStorage.getItem(CUSTOM_DESIGN_KEY);
    if (!text || text.length > MAX_STORAGE_LENGTH) return empty;
    const value = JSON.parse(text);
    if (typeof value?.active !== "boolean") return empty;
    const pack = restorePack(value.pack);
    const previous = restorePack(value.previous);
    const designs: DesignPack[] = [];
    const seen = new Set<string>();
    const append = (design: DesignPack | null) => {
      if (!design) return;
      const json = JSON.stringify(design);
      if (seen.has(json)) return;
      seen.add(json);
      designs.push(design);
    };
    if (Array.isArray(value.designs)) {
      for (const design of value.designs) append(restorePack(design));
    }
    append(pack);
    append(previous);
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
