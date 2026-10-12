import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { push } from "svelte-spa-router";
import { tabs, selected, reorderTabs, deleteTab, tabStripScrollLeft } from "@/store/tabs";
import ATabList from "./ATabList.svelte";

vi.mock("svelte-spa-router", () => ({ push: vi.fn(), location: writable("/works/1") }));
vi.mock("@/store/tabs", () => {
  const tabs = writable([]), selected = writable(0);
  return { tabs, selected, tabStripScrollLeft: writable(0), reorderTabs: vi.fn(), deleteTab: vi.fn(), getSelectedTab: () => get(tabs)[get(selected)] };
});
vi.mock("simplebar", () => ({ default: class {
  constructor(private node: HTMLElement) {}
  getScrollElement() { return this.node; }
  unMount() {}
} }));

let component: ATabList;
let target: HTMLElement;
let animationFrames: Map<number, FrameRequestCallback>;
let frameId = 0;
let resizeCallbacks: ResizeObserverCallback[];
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
beforeEach(() => {
  animationFrames = new Map(); resizeCallbacks = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
    const id = ++frameId; animationFrames.set(id, callback); return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { animationFrames.delete(id); });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  vi.mocked(push).mockClear(); vi.mocked(reorderTabs).mockClear(); vi.mocked(deleteTab).mockClear();
  tabs.set([1, 2, 3].map(id => ({ id, workId: id, type: "works", scrollTo: 0, title: `作品${id}`, path: `/works/${id}` })));
  selected.set(0);
  tabStripScrollLeft.set(0);
  window.history.replaceState({}, "", "#/works/1");
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  component?.$destroy(); document.body.replaceChildren(); vi.restoreAllMocks();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

async function mount(shadow: boolean) {
  const host = document.createElement("div"); document.body.append(host);
  target = document.createElement("div");
  (shadow ? host.attachShadow({ mode: "open" }) : host).append(target);
  component = new ATabList({ target }); await tick();
  const wrappers = [...target.querySelectorAll<HTMLElement>(".tab-wrapper")];
  wrappers.forEach((node, index) => vi.spyOn(node, "getBoundingClientRect").mockReturnValue({ left: 100 + index * 200, top: 50, width: 180, height: 40 } as DOMRect));
  return wrappers.map(node => node.querySelector<HTMLElement>('.tab-container')!);
}
function mouse(node: EventTarget, type: string, x = 350, y = 70, button = 0) {
  node.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y, button, detail: type === "click" ? 1 : 0 }));
}
async function flushFrames() {
  await tick();
  const callbacks = [...animationFrames.values()]; animationFrames.clear();
  callbacks.forEach(callback => callback(performance.now()));
  await tick();
}
function scrollViewport(width: number) {
  const scroller = target.querySelector<HTMLElement>('.overflow-x-auto')!;
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: width });
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({ left: 100, right: 100 + width, width, top: 50, height: 40 } as DOMRect);
  [...target.querySelectorAll<HTMLElement>('.tab-wrapper')].forEach((node, index) => {
    vi.mocked(node.getBoundingClientRect).mockImplementation(() => {
      const left = 100 + index * 200 - scroller.scrollLeft;
      return { left, right: left + 180, top: 50, width: 180, height: 40 } as DOMRect;
    });
  });
  return scroller;
}

function variableViewport(width:number, widths:number[], gap:number, border=0) {
  const scroller=scrollViewport(width);
  Object.defineProperty(scroller,"clientLeft",{configurable:true,value:border});
  let offset=0;
  [...target.querySelectorAll<HTMLElement>(".tab-wrapper")].forEach((node,index)=>{
    const start=offset;offset+=widths[index]+gap;
    vi.mocked(node.getBoundingClientRect).mockImplementation(()=>{
      const left=100+border+start-scroller.scrollLeft;
      return {left,right:left+widths[index],width:widths[index],top:50,height:40} as DOMRect;
    });
  });
  return scroller;
}

describe.each([false, true])("上部タブのクリックと並べ替え（Shadow DOM=%s）", shadow => {
  it("異なる幅・隙間・枠線のタブを往復しても、見切れた側の端だけへ移動する",async()=>{
    const controls=await mount(shadow);
    const scroller=variableViewport(300,[121.5,243.25,84.5],9.75,3);
    scroller.scrollTop=77;await flushFrames();
    for(const [index,expected] of [[1,74.5],[2,168.75],[1,131.25],[0,0]]){
      mouse(controls[index],"mousedown");mouse(window,"mouseup");mouse(controls[index],"click");await flushFrames();
      expect(scroller.scrollLeft).toBeCloseTo(expected);
      const rect=controls[index].parentElement!.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(103);
      expect(rect.right).toBeLessThanOrEqual(403);
      expect(scroller.scrollTop).toBe(77);
    }
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
  it("再描画前にタブを連続クリックしても最後のタブだけを端へ表示する",async()=>{
    const controls=await mount(shadow);
    const scroller=scrollViewport(300);await flushFrames();
    scroller.scrollLeft=60;scroller.dispatchEvent(new Event("scroll"));
    mouse(controls[2],"click");mouse(controls[1],"click");await flushFrames();
    expect(get(selected)).toBe(1);expect(scroller.scrollLeft).toBe(80);
    expect(vi.mocked(push).mock.calls).toEqual([["/works/3"],["/works/2"]]);
    resizeCallbacks.forEach(callback=>callback([],{} as ResizeObserver));await flushFrames();
    expect(scroller.scrollLeft).toBe(80);
  });
  it("タブ選択後にデザインを再挿入しても本文のホイールを奪わない", async () => {
    const controls = await mount(shadow);
    const scroller = scrollViewport(300); await flushFrames();
    Object.defineProperty(scroller, "scrollWidth", {configurable:true, value:600});
    Object.defineProperty(scroller, "scrollBy", {configurable:true, value:vi.fn()});
    const content = document.createElement("article"); target.append(content);
    scroller.dispatchEvent(new MouseEvent("mouseenter"));
    mouse(controls[1], "click"); await flushFrames();
    expect(get(selected)).toBe(1);
    expect(push).toHaveBeenCalledWith("/works/2");
    const left = scroller.scrollLeft;
    const host = shadow ? (target.getRootNode() as ShadowRoot).host : target.parentElement!;
    const fragment = document.createDocumentFragment(); fragment.append(host); document.body.append(fragment);
    const event = new WheelEvent("wheel", {deltaY:120, bubbles:true, composed:true, cancelable:true});
    content.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(scroller.scrollBy).not.toHaveBeenCalled();
    expect(scroller.scrollLeft).toBe(left);
    expect(push).toHaveBeenCalledOnce();
  });
  it("AIデザイン・統計・ゲームの混在タブでもクリック直後に選択を更新する",async()=>{
    tabs.set([
      {id:-102,type:"stats",title:"統計",path:"/stats",scrollTo:0},
      {id:-103,type:"settings",title:"AIデザイン",path:"/settings/design",scrollTo:0},
      {id:7,workId:7,type:"works",title:"長いゲームタイトル",path:"/works/7?gamename=title",scrollTo:0},
    ]);
    window.history.replaceState({},"","#/stats");
    const controls=await mount(shadow);const scroller=scrollViewport(300);await flushFrames();
    for(const [index,offset] of [[1,80],[2,280],[0,0]]){
      mouse(controls[index],"click");await flushFrames();
      expect(get(selected)).toBe(index);expect(scroller.scrollLeft).toBe(offset);
      expect(push).toHaveBeenLastCalledWith(get(tabs)[index].path);
      window.history.replaceState({},"","#"+get(tabs)[index].path);
    }
  });
  it("完全に見えるタブと既存ページの再クリックはスクロール位置や履歴を増やさない",async()=>{
    selected.set(1);window.history.replaceState({},"","#/works/2");
    const controls=await mount(shadow);const scroller=scrollViewport(500);await flushFrames();
    scroller.scrollLeft=150;scroller.dispatchEvent(new Event("scroll"));
    for(let repeat=0;repeat<3;repeat++){
      mouse(controls[1],"mousedown");mouse(window,"mouseup");mouse(controls[1],"click");await flushFrames();
      expect(scroller.scrollLeft).toBe(150);
    }
    expect(push).not.toHaveBeenCalled();
  });
  it("見切れた選択タブを押しても既定のフォーカス移動で中央へ寄せない", async () => {
    selected.set(1);
    const controls = await mount(shadow);
    const scroller = scrollViewport(300); await flushFrames();
    scroller.scrollLeft = 60; scroller.dispatchEvent(new Event("scroll"));
    const focus = vi.spyOn(controls[1], "focus").mockImplementation(options => {
      if (!options?.preventScroll) scroller.scrollLeft = 140;
    });
    const press = new MouseEvent("mousedown", { bubbles:true, composed:true, cancelable:true, button:0 });
    controls[1].dispatchEvent(press);
    // Model the browser's default focus scroll, which jsdom does not perform.
    if (!press.defaultPrevented) controls[1].focus();
    mouse(window, "mouseup"); mouse(controls[1], "click"); await flushFrames();
    expect(scroller.scrollLeft).toBe(80);
    expect(focus).toHaveBeenCalledWith({preventScroll:true});
  });
  it("遷移完了を待つ間も古い選択タブではなくクリックしたタブを端へ表示する", async () => {
    selected.set(2);
    const controls = await mount(shadow);
    const scroller = scrollViewport(300); await flushFrames();
    scroller.scrollLeft = 60; scroller.dispatchEvent(new Event("scroll"));
    mouse(controls[1], "click"); await flushFrames();
    expect(scroller.scrollLeft).toBe(80);
    expect(get(selected)).toBe(1);
    expect(push).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/works/2");
  });
  it("全体が見えるタブはクリックと画面再生成の後も同じ位置を維持する", async () => {
    const controls = await mount(shadow);
    const scroller = scrollViewport(500); await flushFrames(); scroller.scrollLeft = 200;
    scroller.dispatchEvent(new Event("scroll"));
    selected.set(1); await flushFrames();
    mouse(controls[2], "click"); selected.set(2); await flushFrames();
    expect(scroller.scrollLeft).toBe(200);
    component.$destroy(); document.body.replaceChildren();
    await mount(shadow); const nextScroller = scrollViewport(500); await flushFrames();
    expect(nextScroller.scrollLeft).toBe(200);
  });
  it("再生成でも元の横位置を引き継ぎ、切れた側へだけ補正する", async () => {
    await mount(shadow); const scroller = scrollViewport(300);
    selected.set(1); await flushFrames();
    expect(scroller.scrollLeft).toBe(80);
    component.$destroy(); document.body.replaceChildren();
    selected.set(2); await mount(shadow); const nextScroller = scrollViewport(300); await flushFrames();
    expect(nextScroller.scrollLeft).toBe(280);
    component.$destroy(); document.body.replaceChildren();
    selected.set(1); await mount(shadow); const leftScroller = scrollViewport(300); await flushFrames();
    expect(leftScroller.scrollLeft).toBe(200);
  });
  it("右・左で切れた選択タブを端に全表示し、縦スクロールは動かさない", async () => {
    await mount(shadow);
    const scroller = scrollViewport(300); scroller.scrollTop = 77;
    selected.set(1); await flushFrames();
    expect(scroller.scrollLeft).toBe(80);
    selected.set(2); await flushFrames();
    expect(scroller.scrollLeft).toBe(280);
    selected.set(0); await flushFrames();
    expect(scroller.scrollLeft).toBe(0);
    expect(scroller.scrollTop).toBe(77);
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
  it("初期マウントで幅が未確定でも、サイズ確定後に選択タブ全体を表示する", async () => {
    selected.set(2); await mount(shadow);
    const scroller = scrollViewport(0); await flushFrames();
    expect(scroller.scrollLeft).toBe(0);
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    resizeCallbacks.forEach(callback => callback([], {} as ResizeObserver));
    await flushFrames();
    expect(scroller.scrollLeft).toBe(280);
  });
  it("選択中のタブを手で隠した後に再クリックしても全体を表示する", async () => {
    const controls = await mount(shadow);
    const scroller = scrollViewport(300); await flushFrames();
    scroller.scrollLeft = 120;
    mouse(controls[0], "click", 150, 70); await flushFrames();
    expect(scroller.scrollLeft).toBe(0);
  });
  it("押しただけでは遷移せず、微小な動きの後もクリックで一度だけ遷移する", async () => {
    const controls = await mount(shadow);
    mouse(controls[1], "mousedown"); await tick();
    expect(push).not.toHaveBeenCalled();
    mouse(window, "mousemove", 352, 71); await tick();
    expect(target.querySelector('.ghost-tab')).toBeNull();
    mouse(window, "mouseup"); mouse(controls[1], "click"); await tick();
    expect(push).toHaveBeenCalledTimes(1); expect(push).toHaveBeenCalledWith("/works/2");
    expect(reorderTabs).not.toHaveBeenCalled();
  });
  it("並べ替えを終えた後のclickで遷移せず、次の通常クリックは使える", async () => {
    const controls = await mount(shadow);
    mouse(controls[1], "mousedown"); mouse(window, "mousemove", 650, 70); await tick();
    expect(target.querySelector('.ghost-tab')).not.toBeNull();
    mouse(window, "mouseup", 650, 70); await tick(); mouse(controls[1], "click", 650, 70); await tick();
    expect(reorderTabs).toHaveBeenCalledWith(1, 2);
    expect(push).not.toHaveBeenCalled();
    mouse(controls[1], "mousedown"); mouse(window, "mouseup"); mouse(controls[1], "click");
    expect(push).toHaveBeenCalledTimes(1); expect(push).toHaveBeenCalledWith("/works/2");
  });
  it("中クリックは閉じるだけで、右クリックは遷移・ドラッグを始めない", async () => {
    const controls = await mount(shadow);
    mouse(controls[1], "mousedown", 350, 70, 1); mouse(window, "mousemove", 650, 70); await tick();
    expect(deleteTab).toHaveBeenCalledWith(2);
    expect(target.querySelector('.ghost-tab')).toBeNull(); expect(push).not.toHaveBeenCalled();
    mouse(controls[1], "mousedown", 350, 70, 2); mouse(window, "mousemove", 650, 70); await tick();
    expect(target.querySelector('.ghost-tab')).toBeNull(); expect(push).not.toHaveBeenCalled();
  });
  it("タブ外でドラッグを終えた後も閉じるボタンが一度で反応する", async () => {
    const controls = await mount(shadow);
    mouse(controls[1], "mousedown"); mouse(window, "mousemove", 650, 70); await tick();
    mouse(window, "mouseup", 650, 70); await tick();
    const close = controls[1].querySelector('button')!;
    mouse(close, "mousedown"); mouse(close, "click");
    expect(deleteTab).toHaveBeenCalledTimes(1); expect(deleteTab).toHaveBeenCalledWith(2);
    expect(push).not.toHaveBeenCalled();
  });
  it("Spaceはページをスクロールせず遷移し、閉じるボタンは遷移しない", async () => {
    const controls = await mount(shadow);
    const key = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    controls[1].dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true); expect(push).toHaveBeenCalledTimes(1); expect(push).toHaveBeenCalledWith("/works/2");
    vi.mocked(push).mockClear();
    const close = controls[1].querySelector('button')!;
    mouse(close, "mousedown"); mouse(close, "click");
    expect(deleteTab).toHaveBeenCalledWith(2); expect(push).not.toHaveBeenCalled();
  });
});
