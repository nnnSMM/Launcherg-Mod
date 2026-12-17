import { afterEach, describe, expect, it } from "vitest";
import { extensionMarkup } from "./extensionRuntime";
import { replaceExtensionView } from "./extensionRender";

afterEach(() => { document.body.innerHTML = ""; });
function view(html: string) {
  const host = document.createElement("div"); document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const render = (html: string) => replaceExtensionView(shadow, document.createElement("style"), extensionMarkup(html));
  render(html); return { shadow, render };
}
describe("拡張画面の再描画", () => {
  it.each(["input", "textarea"])("%sの連続入力より古い描画結果で文字とカーソルを巻き戻さない", tag => {
    const markup = (value: string) => tag === "input" ? `<input data-event="search" data-live value="${value}">` : `<textarea data-event="search" data-live>${value}</textarea>`;
    const { shadow, render } = view(markup(""));
    const input = shadow.querySelector<HTMLInputElement | HTMLTextAreaElement>(tag)!; input.focus(); input.value = "ke"; input.setSelectionRange(2,2);
    render(markup("k"));
    const next = shadow.querySelector<HTMLInputElement | HTMLTextAreaElement>(tag)!;
    expect(next.value).toBe("ke"); expect(next.selectionStart).toBe(2); expect(shadow.activeElement).toBe(next);
    render(markup("ke")); expect(shadow.querySelector<HTMLInputElement | HTMLTextAreaElement>(tag)!.value).toBe("ke");
  });
  it("入力中の文字と選択範囲を、同じ項目のバックグラウンド再描画で失わない", () => {
    const { shadow, render } = view('<input data-event="search" value=""><p>読み込み中</p>');
    const input = shadow.querySelector("input")!; input.focus(); input.value = "物語を探す"; input.setSelectionRange(2, 4);
    render('<input data-event="search" value=""><p>読み込み完了</p>');
    const next = shadow.querySelector("input")!;
    expect(shadow.activeElement).toBe(next); expect(next.value).toBe("物語を探す"); expect([next.selectionStart,next.selectionEnd]).toEqual([2,4]);
  });
  it("イベントと作品IDを照合し、キーボード操作の対象を維持する", () => {
    const { shadow, render } = view('<button data-event="detail" data-id="1">一</button><button data-event="detail" data-id="2">二</button>');
    shadow.querySelectorAll<HTMLButtonElement>("button")[1].focus();
    render('<button data-event="detail" data-id="2">二の更新</button>');
    expect((shadow.activeElement as HTMLElement)?.dataset.id).toBe("2");
  });
  it("画面・作品が変わる時は古いメモを移さず、生成側が指定した新しい値を尊重する", () => {
    const { shadow, render } = view('<textarea data-event="note" data-id="1">以前の値</textarea>');
    const input = shadow.querySelector("textarea")!; input.focus(); input.value = "編集中";
    render('<textarea data-event="note" data-id="2">別の作品</textarea>');
    expect(shadow.querySelector("textarea")!.value).toBe("別の作品"); expect(shadow.activeElement).toBeNull();
    shadow.querySelector("textarea")!.focus();
    render('<textarea data-event="note" data-id="2">保存後に整形</textarea>');
    expect(shadow.querySelector("textarea")!.value).toBe("保存後に整形");
  });
});
