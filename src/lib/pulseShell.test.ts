import { afterEach, describe, expect, it } from "vitest";
import { applyPulseShell } from "./pulseShell";
import { designSamples } from "./designSamples";
import { formatDesignPack, parseDesignPack } from "./designPack";
import { titlebarMarkup } from "./designTitlebar";
import { isBuiltinPulse, pulseDesignPack } from "./pulseDesign";

afterEach(() => { applyPulseShell(false); delete document.documentElement.dataset.theme; });

describe("Pulseの全画面とportalのデザイン", () => {
  it("JSONのキー順だけ違う同梱版は認識し、同じIDの編集版や外部JSONにはhost装飾を混ぜない", () => {
    const pack = JSON.parse(JSON.stringify(pulseDesignPack));
    expect(isBuiltinPulse({...pack,extension:{...pack.extension,css:pack.extension.css}})).toBe(true);
    expect(isBuiltinPulse({...pack,extension:{...pack.extension,css:pack.extension.css + ':host{color:red}'}})).toBe(false);
    expect(isBuiltinPulse({...pack,name:"自分のデザイン"})).toBe(false);
    expect(isBuiltinPulse(null)).toBe(false);
  });
  it("明暗の配色・容量・タイトルバー契約を満たし、独立して選べる", () => {
    const pulse = designSamples.find(pack => pack.extension.id === "pulse")!;
    expect(pulse.name).toBe("Pulse");
    expect(pulse.extension.nativeLayout).toBe("pulse");
    expect(pulse.extension.permissions).toEqual(["library.read","native.ui"]);
    expect(parseDesignPack(formatDesignPack(pulse))).toEqual(pulse);
    const {fragment} = titlebarMarkup(pulse.titlebar!);
    for (const action of ["sidebar","home","back","forward","add","design","theme","big-picture","minimize","maximize","close"]) {
      expect(fragment.querySelectorAll(`[data-titlebar-action="${action}"]`)).toHaveLength(1);
    }
    expect(fragment.querySelector('[data-titlebar-action="maximize"] [data-titlebar-state="maximized"]')).toBeTruthy();
  });
  it("本文から外に出た共通部品にも同じCSSを一度だけ適用し、解除時に残さない", () => {
    document.documentElement.dataset.theme = "light";
    applyPulseShell(true); applyPulseShell(true);
    expect(document.documentElement.dataset.builtinDesign).toBe("pulse");
    expect(document.querySelectorAll("#launcherg-pulse-portals")).toHaveLength(1);
    const css = document.getElementById("launcherg-pulse-portals")!.textContent!;
    expect(css).not.toContain(":host");
    expect(css).toContain('html[data-builtin-design="pulse"][data-theme][data-theme="light"]');
    for (const selector of [".presentation-modal-panel", ".glass-menu-surface", ".ui-button", ".ui-field", ".CodeMirror", ".tippy-box", ".toastify", "::-webkit-scrollbar", ":focus-visible", ":disabled"]) expect(css).toContain(selector);
    applyPulseShell(false);
    expect(document.documentElement.dataset.builtinDesign).toBeUndefined();
    expect(document.getElementById("launcherg-pulse-portals")).toBeNull();
  });
});
