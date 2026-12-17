import { afterEach, expect, it, vi } from "vitest";
import { get, writable, type Writable } from "svelte/store";
import { tick } from "svelte";

const state = vi.hoisted(() => ({ store: null as unknown as Writable<{isDialogOpen:boolean}> }));
vi.mock("@/store/update", () => {
  const store = writable({status:"available",update:{canInstall:true},isDialogOpen:false,installMessage:"",installProgress:null,error:null});
  state.store = store;
  return {appUpdate:{...store,toggleDialog:()=>store.update(value=>({...value,isDialogOpen:!value.isDialogOpen})),closeDialog:()=>store.update(value=>({...value,isDialogOpen:false}))}};
});
import { appUpdate } from "@/store/update";
import UpdateDialog from "./UpdateDialog.svelte";

afterEach(() => document.body.replaceChildren());
it("Shadow DOMの更新ボタンで更新画面を開閉でき、外側のクリックでは閉じる", async () => {
  const dialog = new UpdateDialog({target:document.body});
  const host = document.createElement('div'); document.body.append(host);
  const root = host.attachShadow({mode:'open'}), button = document.createElement('button');
  button.dataset.titlebarAction = 'update'; root.append(button);
  button.addEventListener('click', () => appUpdate.toggleDialog());
  try {
    for (const open of [true,false]) {
      button.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true,composed:true}));
      button.click(); await tick();
      expect(get(state.store).isDialogOpen).toBe(open);
    }
    button.click(); await tick();
    document.body.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true,composed:true})); await tick();
    expect(get(state.store).isDialogOpen).toBe(false);
  } finally { dialog.$destroy(); }
});

it("更新ダイアログはEscで閉じて更新ボタンに戻る", async () => {
  const button = document.createElement("button");
  document.body.append(button);
  const dialog = new UpdateDialog({target:document.body, props:{getAnchor:()=>button}});
  try {
    button.focus();
    appUpdate.toggleDialog();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("閉じる"));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await tick();
    expect(document.querySelector(".update-dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
    appUpdate.toggleDialog();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("閉じる"));
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    await tick();
    expect(document.querySelector(".update-dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  } finally { dialog.$destroy(); appUpdate.closeDialog(); }
});

it("更新ボタンの直下に表示し、画面端とリサイズに合わせて位置を調整する", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const button = document.createElement("button"); host.attachShadow({mode:"open"}).append(button);
  let x = 900;
  vi.spyOn(button, "getBoundingClientRect").mockImplementation(() => ({left:x, right:x+32, top:10, bottom:42, width:32, height:32, x, y:10, toJSON(){}}));
  const dialog = new UpdateDialog({target:document.body, props:{getAnchor:()=>button, designed:true}});
  try {
    appUpdate.toggleDialog(); await tick(); await tick();
    const panel = document.querySelector<HTMLElement>(".update-dialog")!;
    expect(panel.classList.contains("invisible")).toBe(false);
    expect(panel.classList.contains("designed")).toBe(true);
    expect(panel.style.top).toBe("50px");
    expect(panel.style.left).toBe("900px");
    x = 2000;
    window.dispatchEvent(new Event("resize")); await tick(); await tick();
    expect(Number.parseFloat(panel.style.left)).toBeLessThan(x);
    x = 20;
    window.dispatchEvent(new Event("resize")); await tick(); await tick();
    expect(panel.style.left).toBe("20px");
    button.hidden = true; x = 0;
    window.dispatchEvent(new Event("resize")); await tick(); await tick();
    expect(panel.style.left).toBe("20px");
  } finally { dialog.$destroy(); appUpdate.closeDialog(); vi.restoreAllMocks(); }
});
