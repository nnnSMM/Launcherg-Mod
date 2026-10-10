import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import GeneratedTitlebar from "./GeneratedTitlebar.svelte";
import { sessionTitlebar } from "@/lib/sessionTitlebar";

let component: GeneratedTitlebar | undefined;
afterEach(() => { component?.$destroy(); component = undefined; document.body.innerHTML = ""; });
describe("生成タイトルバーの標準操作との接続", () => {
  it("任意HTML/CSSを隔離し、履歴・最大化・テーマを更新してもボタンを重複させない", async () => {
    component = new GeneratedTitlebar({target:document.body,props:{definition:sessionTitlebar,theme:"dark"}});
    await tick();
    const host = document.querySelector<HTMLElement>(".generated-titlebar")!, root = host.shadowRoot!;
    expect(root.querySelector('[data-titlebar-drag]')?.textContent).toContain("Launcherg");
    expect(root.querySelectorAll('[data-titlebar-action="design"]')).toHaveLength(1);
    expect((root.querySelector('[data-titlebar-action="back"]') as HTMLButtonElement).disabled).toBe(true);
    component.$set({theme:"light",canGoBack:true,isMaximized:true}); await tick();
    expect(host.dataset.theme).toBe("light");
    expect((root.querySelector('[data-titlebar-action="back"]') as HTMLButtonElement).disabled).toBe(false);
    expect(root.querySelector('[data-titlebar-action="maximize"]')?.getAttribute("aria-pressed")).toBe("true");
    component.$set({definition:{...sessionTitlebar,css:':host{height:64px}button{border-radius:50%}'}}); await tick();
    expect(root.querySelector('style')?.textContent).toContain('height:64px');
    expect((root.querySelector('[data-titlebar-action="back"]') as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelector('[data-titlebar-action]')).toBeNull();
  });
  it("不正なタイトルバーは標準バーへ復帰する通知を返す", async () => {
    component = new GeneratedTitlebar({target:document.body,props:{definition:sessionTitlebar,theme:'dark'}});
    const failure = vi.fn(); component.$on("failure", failure); component.$set({definition:{html:"<div>invalid</div>",css:""}}); await tick();
    expect(failure).toHaveBeenCalledOnce();
  });
});
