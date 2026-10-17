import { afterEach, describe, expect, it } from "vitest";
import { applyShioriShell } from "./shioriShell";
import { isBuiltinShiori, shioriDesignPack } from "./shioriDesign";
import { designSamples } from "./designSamples";
import { MAX_DESIGN_LENGTH, MAX_EXTENSION_CSS, formatDesignPack, parseDesignPack } from "./designPack";
import { titlebarMarkup } from "./designTitlebar";
import { extensionCss } from "./extensionRuntime";

afterEach(() => { applyShioriShell(false); delete document.documentElement.dataset.theme; delete document.documentElement.dataset.builtinDesign; });

describe("Shioriの配布デザインと補助画面", () => {
  it("9番目の通常JSONとして保存・取込でき、容量と操作契約を満たす", () => {
    expect(designSamples).toHaveLength(9);
    expect(designSamples[8]).toEqual(shioriDesignPack);
    const encoded = formatDesignPack(shioriDesignPack);
    expect(parseDesignPack(encoded)).toEqual(shioriDesignPack);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThan(MAX_DESIGN_LENGTH);
    expect(new TextEncoder().encode(shioriDesignPack.extension.css).byteLength).toBeLessThan(MAX_EXTENSION_CSS);
    expect(extensionCss(shioriDesignPack.extension.css)).toContain(".shiori-resume");
    const {fragment} = titlebarMarkup(shioriDesignPack.titlebar!);
    for (const action of ["sidebar","back","forward","home","add","companion","big-picture","theme","design","standard","minimize","maximize","close"]) expect(fragment.querySelectorAll(`[data-titlebar-action="${action}"]`)).toHaveLength(1);
    for (const state of ["normal","maximized","dark","light"]) expect(fragment.querySelector(`[data-titlebar-state="${state}"]`)).toBeTruthy();
  });
  it("キー順を変えた同一packだけを信頼し、同じIDの改変にhost CSSを与えない", () => {
    const copy = parseDesignPack(JSON.stringify(shioriDesignPack));
    expect(isBuiltinShiori({...copy, extension:{...copy.extension}})).toBe(true);
    expect(isBuiltinShiori({...copy,name:"自分の栞"})).toBe(false);
    expect(isBuiltinShiori({...copy,extension:{...copy.extension,css:copy.extension.css+":host{color:red}"}})).toBe(false);
    expect(isBuiltinShiori(null)).toBe(false);
  });
  it("全補助windowを同じscopeで装飾し、Pulseの属性を壊さず解除する", () => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.builtinDesign = "pulse";
    for (const windowLabel of ["main","overlay","screenshot_window","screenshot_notification_1","tray_menu","companion"]) {
      applyShioriShell(true,windowLabel);
      expect(document.documentElement.dataset.shioriWindow).toBe(windowLabel);
      expect(document.querySelectorAll("#launcherg-shiori-portals")).toHaveLength(1);
    }
    const css = document.getElementById("launcherg-shiori-portals")!.textContent!;
    expect(css).not.toContain(":host");
    for (const selector of [".CodeMirror",".toastify",".tippy-box",".presentation-modal-panel",".glass-menu-surface",".big-picture",".mobile-shell",".tray-root",".notification-shell",".landing",":focus-visible",":disabled","::-webkit-scrollbar"]) expect(css).toContain(selector);
    expect(css).toContain('[data-theme="light"]');
    applyShioriShell(false);
    expect(document.documentElement.dataset.shioriDesign).toBeUndefined();
    expect(document.documentElement.dataset.shioriWindow).toBeUndefined();
    expect(document.documentElement.dataset.builtinDesign).toBe("pulse");
    expect(document.getElementById("launcherg-shiori-portals")).toBeNull();
  });
});
