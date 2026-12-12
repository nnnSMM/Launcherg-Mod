import { afterEach, describe, expect, it, vi } from "vitest";
import SearchInput from "./SearchInput.svelte";

let component:SearchInput | undefined;
afterEach(() => {component?.$destroy();component=undefined;vi.useRealTimers();});
describe("検索ショートカットのShadow DOM対応", () => {
  it("埋め込み画面の編集入力からフォーカスを奪わない", async () => {
    vi.useFakeTimers();component=new SearchInput({target:document.body,props:{value:""}});
    const search=document.querySelector("input")!;vi.spyOn(search,"getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const host=document.createElement("div");document.body.append(host);
    const root=host.attachShadow({mode:"open"}), memo=document.createElement("textarea");root.append(memo);memo.focus();
    memo.dispatchEvent(new KeyboardEvent("keydown",{key:"/",bubbles:true,composed:true}));await vi.advanceTimersByTimeAsync(25);
    expect(root.activeElement).toBe(memo);
  });
  it("非表示の検索入力は対象外にし、表示中だけフォーカスする", async () => {
    vi.useFakeTimers();component=new SearchInput({target:document.body,props:{value:""}});
    const search=document.querySelector("input")!;
    document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"/",bubbles:true}));await vi.advanceTimersByTimeAsync(25);expect(document.activeElement).not.toBe(search);
    vi.spyOn(search,"getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"/",bubbles:true}));await vi.advanceTimersByTimeAsync(25);expect(document.activeElement).toBe(search);
  });
});

it("検索欄全体から入力でき、変換中は検索を確定しない", async () => {
  component = new SearchInput({ target: document.body, props: { value: "", globalSearch: true } });
  const submit = vi.fn();
  component.$on("submit", submit);
  const input = document.querySelector("input")!;
  const label = document.querySelector("kbd")!.closest("label")!;
  expect(label.control).toBe(input);
  const activated = vi.fn();
  input.addEventListener("click", activated);
  label.click();
  expect(activated).toHaveBeenCalledOnce();
  input.focus();
  input.value = "作品";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
  expect(submit).not.toHaveBeenCalled();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(submit).toHaveBeenCalledOnce();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await Promise.resolve();
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(document.activeElement).not.toBe(input);
});
