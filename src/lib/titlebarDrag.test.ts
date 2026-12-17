import { afterEach, describe, expect, it } from "vitest";
import { shouldStartTitlebarDrag } from "./titlebarDrag";

afterEach(() => { document.body.replaceChildren(); });

function dragFrom(target: Element, boundary: HTMLElement, options: { trusted?: boolean; button?: number; prevented?: boolean } = {}) {
  let result = false;
  boundary.addEventListener("mousedown", event => {
    // jsdom only creates untrusted events. Keep its real composed path while
    // supplying the browser's trusted-input flag for the hit-target cases.
    result = shouldStartTitlebarDrag({
      isTrusted: options.trusted ?? true,
      button: event.button,
      defaultPrevented: event.defaultPrevented,
      composedPath: () => event.composedPath(),
    } as MouseEvent, boundary);
  }, { once: true });
  const event = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true, button: options.button ?? 0 });
  if (options.prevented) event.preventDefault();
  target.dispatchEvent(event);
  return result;
}

describe("タイトルバーのドラッグ領域", () => {
  it("標準バーの中央・端・操作群の隙間からドラッグできる", () => {
    const bar = document.createElement("div");
    bar.innerHTML = '<div class="actions"><span class="divider"></span></div><div class="brand"><img><span>Launcherg</span></div>';
    document.body.append(bar);
    for (const target of [bar, ...bar.querySelectorAll("*")]) expect(dragFrom(target, bar)).toBe(true);
  });

  it("生成バーのShadow DOM内の余白とロゴ、およびホストの余白もドラッグできる", () => {
    const bar = document.createElement("div");
    document.body.append(bar);
    const shadow = bar.attachShadow({ mode: "open" });
    shadow.innerHTML = '<header><nav><span></span></nav><div data-titlebar-drag><img><span>Launcherg</span></div></header>';
    for (const target of [bar, ...shadow.querySelectorAll("*")]) expect(dragFrom(target, bar)).toBe(true);
  });

  it.each(["button", "a", "input", "select", "textarea", "label", "summary", 'div role="button"', 'div role="link"', 'div contenteditable="true"'])("%s の操作・子要素はドラッグさせない", markup => {
    const tag = markup.split(" ")[0];
    const bar = document.createElement("div");
    document.body.append(bar);
    const shadow = bar.attachShadow({ mode: "open" });
    shadow.innerHTML = `<${markup}></${tag}>`;
    const control = shadow.firstElementChild!;
    if (!["input", "select", "textarea"].includes(tag)) control.innerHTML = '<span><svg><path/></svg></span>';
    for (const target of [control, ...control.querySelectorAll("*")]) expect(dragFrom(target, bar)).toBe(false);
  });

  it("右・中クリック、取り消し済みの操作、合成イベントはドラッグさせない", () => {
    const bar = document.createElement("div");
    document.body.append(bar);
    for (const options of [{ button: 1 }, { button: 2 }, { prevented: true }, { trusted: false }]) expect(dragFrom(bar, bar, options)).toBe(false);
    expect(shouldStartTitlebarDrag(new MouseEvent("mousedown"), bar)).toBe(false);
  });
});
