import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import ScrollableHorizontal from "./ScrollableHorizontal.svelte";

vi.mock("simplebar", () => ({ default: class {
  constructor(private node: HTMLElement) {}
  getScrollElement() { return this.node; }
  unMount() {}
} }));

const components: ScrollableHorizontal[] = [];
afterEach(() => {
  components.splice(0).forEach(component => component.$destroy());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(shadow: boolean) {
  const host = document.createElement("div"); document.body.append(host);
  const root = shadow ? host.attachShadow({mode:"open"}) : host;
  const target = document.createElement("div"); root.append(target);
  components.push(new ScrollableHorizontal({target})); await tick();
  const strip = target.querySelector<HTMLElement>(".overflow-x-auto")!;
  Object.defineProperties(strip, {
    clientWidth: {configurable:true, value:200},
    scrollWidth: {configurable:true, value:600},
  });
  Object.defineProperty(strip, "scrollBy", {configurable:true, value:vi.fn()});
  const child = document.createElement("button"); strip.append(child);
  const body = document.createElement("article"); target.append(body);
  return {host, strip, child, body};
}
function wheel(target: EventTarget, init: WheelEventInit = {}) {
  const event = new WheelEvent("wheel", {bubbles:true, composed:true, cancelable:true, deltaY:30, ...init});
  target.dispatchEvent(event);
  return event;
}

describe.each([false, true])("横スクロールの入力範囲 (Shadow DOM: %s)", shadow => {
  it("ホバーしたデザインの再挿入後もゲーム本文のホイールを奪わない", async () => {
    const {host, strip, body} = await mount(shadow);
    strip.dispatchEvent(new MouseEvent("mouseenter"));
    // Native view reuse detaches the host without a matching mouseleave.
    const fragment = document.createDocumentFragment(); fragment.append(host); document.body.append(fragment);
    expect(wheel(body).defaultPrevented).toBe(false);
    expect(strip.scrollBy).not.toHaveBeenCalled();
  });
  it("子要素のホイールはその列だけを横へ送り、別の列を動かさない", async () => {
    const first = await mount(shadow), second = await mount(shadow);
    first.strip.dispatchEvent(new MouseEvent("mouseenter"));
    second.strip.dispatchEvent(new MouseEvent("mouseenter"));
    expect(wheel(first.child).defaultPrevented).toBe(true);
    expect(first.strip.scrollBy).toHaveBeenCalledOnce();
    expect(first.strip.scrollBy).toHaveBeenCalledWith({left:150, behavior:"smooth"});
    expect(second.strip.scrollBy).not.toHaveBeenCalled();
  });
  it("はみ出しのない列、ズーム、横方向の入力はブラウザーへ渡す", async () => {
    const {strip, child} = await mount(shadow);
    strip.dispatchEvent(new MouseEvent("mouseenter"));
    expect(wheel(child, {ctrlKey:true}).defaultPrevented).toBe(false);
    expect(wheel(child, {deltaY:0, deltaX:20}).defaultPrevented).toBe(false);
    Object.defineProperty(strip, "scrollWidth", {value:200});
    expect(wheel(child).defaultPrevented).toBe(false);
    expect(strip.scrollBy).not.toHaveBeenCalled();
  });
  it("子要素が処理済みのホイールで列を動かさない", async () => {
    const {strip, child} = await mount(shadow);
    child.addEventListener("wheel", event => event.preventDefault());
    wheel(child);
    expect(strip.scrollBy).not.toHaveBeenCalled();
  });
  it("終了した列からホイールとスクロールのリスナーを外す", async () => {
    const {strip, child} = await mount(shadow);
    strip.dispatchEvent(new MouseEvent("mouseenter"));
    components.pop()!.$destroy();
    expect(wheel(child).defaultPrevented).toBe(false);
    expect(strip.scrollBy).not.toHaveBeenCalled();
  });
});
