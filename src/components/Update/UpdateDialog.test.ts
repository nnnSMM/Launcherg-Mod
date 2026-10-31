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
