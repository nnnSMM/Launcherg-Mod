import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeViews, nativeViewForRoute, type NativeViewName } from "./extensionNativeViews";
import { exampleExtensionPack } from "./extensionExample";
import scrollbarStyles from "@/scrollbars.css?raw";

const extension = exampleExtensionPack.extension;
const fragment = (name = "library") => {
  const template = document.createElement("template");
  template.innerHTML = `<main class="session-native" data-native-view="${name}" data-event="leak"><input value="untrusted"></main>`;
  return template.content;
};
afterEach(() => { document.body.replaceChildren(); });

describe("標準画面部品の隔離と寿命", () => {
  it.each(["pulse", "shiori"] as const)("%sは過去の外枠・ホームCSSを土台に混ぜず、専用構造のCSSだけを補う", async layout => {
    const stylesheets = vi.spyOn(document,"styleSheets","get").mockReturnValue([] as unknown as StyleSheetList);
    const views = createNativeViews({...extension,nativeLayout:layout},async(_name,target) => {
      target.innerHTML = `<div class="${layout}-workspace s-Workspace"><div class="${layout}-library s-Library"></div></div>`;
      return {$destroy:vi.fn()};
    });
    try {
      const output = fragment(); views.prepare(output,".own-pulse{color:blue}","/demo","dark",[]); document.body.append(output);
      const styles = document.querySelector("main")!.shadowRoot!.querySelectorAll("style");
      await vi.waitFor(() => expect(styles[0].textContent).toContain(`.${layout}-workspace.s-Workspace`));
      expect(styles[0].textContent).toContain(`.${layout}-library.s-Library`);
      for (const old of [".atelier-layout",".folio-home-workspace",".session-home-native",".session-design-browser"]) expect(styles[0].textContent).not.toContain(old);
      expect(styles[1].textContent).toContain(".own-pulse");
    } finally {views.destroy();stylesheets.mockRestore();}
  });
  it("独自のラッパーがあるSessionホームは通常の配置を保持する", async () => {
    const views = createNativeViews(extension,async()=>({$destroy:vi.fn()}));
    try {
      const template = document.createElement("template");
      template.innerHTML = '<div class="session-design-browser"><section><main data-native-view="library"></main></section></div>';
      views.prepare(template.content,"","/demo","dark",[]); document.body.append(template.content);
      expect(document.querySelector("main")!.classList.contains("session-home-native")).toBe(false);
    } finally { views.destroy(); }
  });
  it.each(["session", "folio"] as const)("%sのホームだけに必要な全幅プレイヤーの構成を付ける", async layout => {
    const views = createNativeViews({...extension,nativeLayout:layout},async()=>({$destroy:vi.fn()}));
    try {
      const template = document.createElement("template");
      template.innerHTML = '<div class="session-design-browser"><aside class="session-design-list"></aside><main data-native-view="library"></main></div>';
      views.prepare(template.content,"","/demo","dark",[]); document.body.append(template.content);
      expect(document.querySelector("main")!.classList.contains("session-home-native")).toBe(layout === "session");
      // Other routes retain the normal frame.
      views.setRoute("/stats");
      const stats = fragment("stats"); views.prepare(stats,"","/stats","dark",[]); document.body.replaceChildren(stats);
      expect(document.querySelector("main")!.classList.contains("session-home-native")).toBe(false);
    } finally { views.destroy(); }
  });
  it("Shadow DOMのsheetが外側に混じっても自己複写せず、連続更新でCSSが増えない", async () => {
    const source = document.createElement("style"); source.textContent = ".document-only{color:blue}"; document.head.append(source);
    const leaked = document.createElement("style"); leaked.textContent = ".leaked-shadow{color:red}"; document.head.append(leaked);
    const leakedSheet = leaked.sheet!; leaked.remove();
    const stylesheets = vi.spyOn(document, "styleSheets", "get").mockReturnValue([source.sheet!, leakedSheet] as unknown as StyleSheetList);
    const views = createNativeViews(extension, async (_name, target) => {
      target.innerHTML = '<div class="design-studio s-Studio"></div>';
      return {$destroy:vi.fn()};
    });
    try {
      const output = fragment(); views.prepare(output, "", "/demo", "dark", []); document.body.append(output);
      const base = document.querySelector("main")!.shadowRoot!.querySelector("style")!;
      await vi.waitFor(() => expect(base.textContent).toContain(".design-card.s-Studio"));
      const expectedCss = base.textContent;
      expect(expectedCss).toContain(".document-only");
      expect(expectedCss).not.toContain(".leaked-shadow");
      for (let index = 0; index < 5; index++) {
        const next = fragment(); views.prepare(next, "", "/demo", index % 2 ? "light" : "dark", []);
        document.body.replaceChildren(next); views.restoreFocus();
        expect(base.textContent).toBe(expectedCss);
      }
    } finally { views.destroy(); stylesheets.mockRestore(); source.remove(); }
  });
  it("編集画面の遅延マウントでも同梱CSSを使い、生成CSSを後から重ねる", async () => {
    const stylesheets = vi.spyOn(document, "styleSheets", "get").mockReturnValue([] as unknown as StyleSheetList);
    const views = createNativeViews(extension, async (_name, target) => {
      target.innerHTML = '<div class="design-studio s-Studio"></div>';
      return {$destroy:vi.fn()};
    }, undefined, true);
    try {
      const output = fragment("design"); views.prepare(output, ".design-card{border-radius:0}", "/settings/design", "light", []); document.body.append(output);
      const styles = document.querySelector("main")!.shadowRoot!.querySelectorAll("style");
      await vi.waitFor(() => expect(styles[0].textContent).toContain(".design-card.s-Studio"));
      expect(styles[1].textContent).toContain(".design-card{border-radius:0}");
    } finally { views.destroy(); stylesheets.mockRestore(); }
  });
  it("同じnative画面の再挿入で編集・本文・テキスト欄の通常スクロールを維持する", async () => {
    const views = createNativeViews(extension, async (_name, target) => {
      target.innerHTML = '<div class="library-home"><div class="design-studio"><textarea></textarea></div><div class="heatmap-scroll-area"></div></div>';
      return {$destroy:vi.fn()};
    });
    try {
      const initial = fragment(); views.prepare(initial, "", "/demo", "dark", []); document.body.append(initial);
      await vi.waitFor(() => expect(document.querySelector("main")!.shadowRoot!.querySelector("textarea")).not.toBeNull());
      const root = document.querySelector("main")!.shadowRoot!;
      const home = root.querySelector<HTMLElement>(".library-home")!;
      const studio = root.querySelector<HTMLElement>(".design-studio")!;
      const textarea = root.querySelector<HTMLTextAreaElement>("textarea")!;
      const heatmap = root.querySelector<HTMLElement>(".heatmap-scroll-area")!;
      home.scrollTop = 240; studio.scrollTop = 128; textarea.scrollTop = 64; heatmap.scrollLeft = 56;
      const next = fragment(); views.prepare(next, "", "/demo", "light", []);
      for (const element of [home, studio, textarea, heatmap]) { element.scrollTop = 0; element.scrollLeft = 0; }
      document.body.replaceChildren(next); views.restoreFocus();
      expect([home.scrollTop, studio.scrollTop, textarea.scrollTop, heatmap.scrollLeft]).toEqual([240, 128, 64, 56]);
    } finally { views.destroy(); }
  });
  it.each(["session", "folio"] as const)("%sは日別データ読込後に追加されるヒートマップのセルCSSを補う", async layout => {
    const stylesheets = vi.spyOn(document, "styleSheets", "get").mockReturnValue([] as unknown as StyleSheetList);
    let content!: HTMLElement;
    const views = createNativeViews({...extension, nativeLayout:layout}, async (_name, target) => {
      content = target;
      target.innerHTML = '<div class="stats-page s-Stats"></div>';
      return {$destroy:vi.fn()};
    });
    try {
      const output = fragment("stats"); views.prepare(output, "", "/stats", "dark", []); document.body.append(output);
      const styles = document.querySelector("main")!.shadowRoot!.querySelectorAll("style");
      await vi.waitFor(() => expect(styles[0].textContent).toContain(".stats-panel.s-Stats"));
      // Model IPC finishing after mount, with no stylesheet load or head change.
      content.querySelector(".stats-page")!.innerHTML = '<section class="play-heatmap s-Heatmap"><div class="heatmap-grid s-Heatmap"></div></section>';
      await vi.waitFor(() => expect(styles[0].textContent).toContain(".heatmap-cell.s-Heatmap"));
      const heatmap = content.querySelector(".play-heatmap")!;
      heatmap.className = "play-heatmap s-Reloaded";
      await vi.waitFor(() => expect(styles[0].textContent).toContain(".heatmap-cell.s-Reloaded"));
      heatmap.remove();
      await vi.waitFor(() => expect(styles[0].textContent).not.toContain(".heatmap-cell.s-Reloaded"));
      expect(styles[1].textContent).toContain(scrollbarStyles);
    } finally { views.destroy(); stylesheets.mockRestore(); }
  });
  it.each(["session", "folio"] as const)("%sは外側のCSSが未読込・参照不可でもプレイ記録と状態編集の装飾を維持する", async layout => {
    const stylesheets = vi.spyOn(document, "styleSheets", "get").mockReturnValue([] as unknown as StyleSheetList);
    const mount = vi.fn(async (name: NativeViewName, target: HTMLElement) => {
      target.innerHTML = name === "stats"
        ? '<div class="stats-page s-Stats"><section class="play-journal s-Journal"></section></div>'
        : '<div class="bulk-editor s-Bulk"></div>';
      return {$destroy:vi.fn()};
    });
    const views = createNativeViews({...extension, nativeLayout:layout}, mount);
    try {
      const stats = fragment("stats"); views.prepare(stats, "", "/stats", "dark", []); document.body.append(stats);
      await vi.waitFor(() => expect(document.querySelector("main")!.shadowRoot!.querySelector("style")!.textContent).toContain(".journal-heading.s-Journal"));
      const unavailable = { get cssRules() { throw new DOMException("stylesheet unavailable", "SecurityError"); } };
      stylesheets.mockReturnValue([unavailable] as unknown as StyleSheetList);
      const bulk = fragment("play-status"); views.prepare(bulk, "", "/settings/play-status", "light", []); document.body.replaceChildren(bulk);
      await vi.waitFor(() => expect(document.querySelector("main")!.shadowRoot!.querySelector("style")!.textContent).toContain(".folio-state-choices.s-Bulk"));
      expect(document.querySelector("main")!.dataset.theme).toBe("light");
    } finally { views.destroy(); stylesheets.mockRestore(); }
  });
  it("同じ標準画面を再描画してもタブ列と目録のスクロール位置を維持する", async () => {
    const mount = vi.fn(async (_name, target:HTMLElement) => {
      const scroller = document.createElement("div"); scroller.className = "simplebar-content-wrapper";
      target.append(scroller); return {$destroy:vi.fn()};
    });
    const views = createNativeViews(extension, mount);
    try {
      const initial = fragment(); views.prepare(initial, "", "/demo", "dark", []); document.body.append(initial);
      await mount.mock.results[0].value;
      const host = document.body.querySelector("main")!;
      const scroller = host.shadowRoot!.querySelector<HTMLElement>(".simplebar-content-wrapper")!;
      scroller.scrollLeft = 476; scroller.scrollTop = 32;
      const next = fragment(); views.prepare(next, "", "/demo", "dark", []);
      // Model Chromium resetting offsets while the reused host is detached.
      scroller.scrollLeft = 0; scroller.scrollTop = 0;
      document.body.replaceChildren(next); views.restoreFocus();
      expect(scroller.scrollLeft).toBe(476); expect(scroller.scrollTop).toBe(32);
      expect(mount).toHaveBeenCalledOnce();
    } finally { views.destroy(); }
  });
  it("既存メモや未対応ルートを標準部品で横取りしない", () => {
    expect(nativeViewForRoute("/memos/7")).toBeNull();
    expect(nativeViewForRoute("/settings/design")).toBe("design");
    expect(nativeViewForRoute("/works/7?gamename=x")).toBe("work");
  });
  it("生成画面には編集部品を渡さず、ホストだけが権限を増やさず編集を表示できる", async () => {
    const mount = vi.fn(async (_name: NativeViewName) => ({$destroy:vi.fn()}));
    const workerViews = createNativeViews(extension, mount);
    const editorViews = createNativeViews({...extension, permissions:[]}, mount, undefined, true);
    try {
      expect(() => workerViews.prepare(fragment("design"), "", "/settings/design", "dark", [])).toThrow("アプリ");
      expect(() => editorViews.prepare(fragment("library"), "", "/demo", "dark", [])).toThrow("アプリ");
      const output = fragment("design"); editorViews.prepare(output, "", "/settings/design", "dark", []); document.body.append(output);
      await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce());
      expect(mount.mock.calls[0][0]).toBe("design");
    } finally { workerViews.destroy(); editorViews.destroy(); }
  });
  it("許可・現在ルート・登録ID・部品数を検証する", () => {
    const noPermission = createNativeViews({...extension,permissions:["library.read"]}, vi.fn());
    const views = createNativeViews(extension, vi.fn());
    try {
      expect(() => noPermission.prepare(fragment(), "", "/demo", "dark", [7])).toThrow("許可");
      expect(() => views.prepare(fragment("work"), "", "/demo", "dark", [7])).toThrow("対応");
      expect(() => views.prepare(fragment("work"), "", "/works/8", "dark", [7])).toThrow("登録済み");
      const two = fragment(); two.append(fragment());
      expect(() => views.prepare(two, "", "/demo", "dark", [7])).toThrow("1つ");
    } finally { views.destroy(); noPermission.destroy(); }
  });
  it("一覧待ちでも権限・部品数・現在ルートの検証は省略しない", () => {
    const noPermission = createNativeViews({...extension,permissions:["library.read"]}, vi.fn());
    const views = createNativeViews(extension, vi.fn());
    try {
      expect(() => noPermission.prepare(fragment("work"), "", "/works/7", "dark", [], true)).toThrow("許可");
      expect(() => views.prepare(fragment("library"), "", "/works/7", "dark", [], true)).toThrow("対応");
      const two = fragment("work"); two.append(fragment("work"));
      expect(() => views.prepare(two, "", "/works/7", "dark", [], true)).toThrow("1つ");
    } finally { views.destroy(); noPermission.destroy(); }
  });
  it("生成された子要素を除去し、更新でも入力・フォーカス・部品を保持する", async () => {
    const destroy = vi.fn();
    const mount = vi.fn(async (_name, target:HTMLElement) => { const input=document.createElement("input");input.value="標準メモ";target.append(input);return {$destroy:destroy}; });
    const views = createNativeViews(extension, mount);
    try {
      const initial = fragment(); views.prepare(initial, "input{color:red}", "/demo", "dark", []); document.body.append(initial);
      await mount.mock.results[0].value;
      const host = document.body.querySelector("main")!;
      expect(host.childNodes).toHaveLength(0); expect(host.hasAttribute("data-event")).toBe(false);
      const input = host.shadowRoot!.querySelector("input")!; input.focus();
      const next = fragment(); views.prepare(next, "input{color:blue}", "/demo", "light", []); document.body.replaceChildren(next);views.restoreFocus();
      expect(mount).toHaveBeenCalledOnce(); expect(destroy).not.toHaveBeenCalled();
      expect(host.dataset.theme).toBe("light");expect(input.value).toBe("標準メモ");expect(host.shadowRoot!.activeElement).toBe(input);
      expect(host.shadowRoot!.querySelectorAll("style")[1].textContent).toBe("input{color:blue}\n" + scrollbarStyles);
    } finally { views.destroy(); }
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce());
  });
  it("終了・ルート変更で未完了マウントを中断し、遅れた結果も破棄する", async () => {
    let resolve!: (value:{$destroy:()=>void}) => void;
    const destroy = vi.fn(), mount = vi.fn((_name:NativeViewName, _target:HTMLElement, _id:number, _signal:AbortSignal) => new Promise<{$destroy:()=>void}>(done => {resolve=done;}));
    const views = createNativeViews(extension, mount);
    views.prepare(fragment(), "", "/demo", "dark", []);
    const signal = mount.mock.calls[0][3] as AbortSignal;
    views.prepare(document.createDocumentFragment(), "", "/memos/7", "dark", []);
    expect(signal.aborted).toBe(true);
    resolve({$destroy:destroy});await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce());
    views.destroy(); expect(destroy).toHaveBeenCalledOnce();
  });
  it("標準部品の読み込み失敗をホストへ通知する", async () => {
    const failed=vi.fn(), views=createNativeViews(extension,vi.fn(async () => {throw new Error("load failed");}),failed);
    try {
      const output=fragment();views.prepare(output,"","/demo","dark",[]);document.body.append(output);
      await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.stringContaining("load failed")));
      expect(document.body.querySelector("main")!.shadowRoot!.querySelector('[role="alert"]')?.textContent).toContain("読み込めません");
    } finally {views.destroy();}
  });
  it("標準部品へ任意指定の再現レイアウトを渡し、更新でも部品を維持する", async () => {
    const mount = vi.fn(async () => ({$destroy:vi.fn()}));
    const views = createNativeViews({...extension,nativeLayout:"orbit"}, mount);
    try {
      views.prepare(fragment(), "", "/demo", "dark", []);
      await mount.mock.results[0].value;
      expect(mount.mock.calls[0]).toEqual(["library",expect.any(HTMLElement),0,expect.any(AbortSignal),"/demo","orbit"]);
      views.prepare(fragment(), "", "/demo", "light", []);
      expect(mount).toHaveBeenCalledOnce();
    } finally { views.destroy(); }
  });
  it("標準部品に土台を適用し、通常の生成CSSとimportantの優先順位を保持する", async () => {
    const source = document.createElement("style");
    source.textContent = ".session-bulk{display:flex!important}";
    document.head.append(source);
    const views = createNativeViews(extension, async()=>({$destroy:vi.fn()}));
    try {
      const output = fragment();
      views.prepare(output, ".session-bulk{display:grid!important}", "/demo", "dark", []);
      document.body.append(output);
      const styles = document.body.querySelector("main")!.shadowRoot!.querySelectorAll("style");
      expect(styles[0].textContent).toContain("@layer launcherg-utilities,launcherg-native-foundation;");
      expect(styles[0].textContent).toContain("@layer launcherg-utilities{");
      expect(styles[0].textContent).toContain(".session-posters");
      expect(styles[1].textContent).toBe(".session-bulk{display:grid!important}\n" + scrollbarStyles);
    } finally {views.destroy(); source.remove();}
  });
});
