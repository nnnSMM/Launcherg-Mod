import { describe, expect, it } from "vitest";
import { exampleExtensionPack } from "./extensionExample";
import { extensionBroker, extensionCss, extensionMarkup } from "./extensionRuntime";
describe("生成画面と実行環境の隔離", () => {
  it("スクリプト・URL・イベント属性・トップレイヤー呼出を除去する", () => {
    const fragment = extensionMarkup('<script>alert(1)</script><style>body{display:none}</style><iframe src="https://example.com"></iframe><a href="javascript:alert(1)">リンク</a><img src="https://example.com" onerror="alert(1)" data-work-id="7"><button popovertarget="p" commandfor="p" command="show-modal">開く</button><div id="p" popover style="position:fixed">表示</div><svg><foreignObject>bad</foreignObject><path fill="url(https://example.com)" d="M0 0"/></svg>');
    expect(fragment.querySelector("script,style,iframe,foreignObject")).toBeNull();
    expect(fragment.querySelector("img")?.getAttribute("data-work-id")).toBe("7");
    for (const element of fragment.querySelectorAll("*")) for (const attribute of element.attributes) expect(attribute.name).not.toMatch(/^(?:on|src|href|style|popover|command)/);
    expect(fragment.querySelector("path")?.hasAttribute("fill")).toBe(false);
  });
  it("各画面の自由なレイアウト・SVGは保持する", () => {
    expect(extensionCss('@media(max-width:800px){.hero > img{height:300px}}@keyframes fade{to{opacity:1}}')).toContain("@media");
    expect(extensionMarkup('<main><button data-event="select" data-id="7"><svg viewBox="0 0 24 24"><path d="M0 0L10 10"/></svg></button><input data-event="goal" type="number"></main>').querySelectorAll("main,button,svg,path,input")).toHaveLength(5);
  });
  it.each(['@import "https://example.com";', 'a{background:u/**/rl(https://example.com)}', 'a{background:image-set("https://example.com")}', 'a{background:u\\72l(https://example.com)}', '@font-face{font-family:x;src:local(x)}'])("外部リソースを取得するCSSを拒否する: %s", css => {
    expect(() => extensionCss(css)).toThrow();
  });
  it("生成コードをiframeスクリプトへ混ぜずWorker内に格納し、CSPを継承させる", () => {
    const broker = extensionBroker({ ...exampleExtensionPack.extension, javascript: "app.render('</script><script>alert(1)</script>');" }, "channel");
    expect(broker.match(/<script>/g)).toHaveLength(1);
    expect(broker).toContain("connect-src 'none'");
    expect(broker).toContain("new Worker");
    expect(broker).toContain("\\u003c/script>");
  });
});
