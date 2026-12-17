import { afterEach, describe, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { exampleExtensionPack } from "./extensionExample";
import { extensionBroker, extensionCss, extensionMarkup } from "./extensionRuntime";

function runtime(javascript: string) {
  const output: any[] = [];
  let source = "", receive!: (event: any) => void, worker!: FakeWorker;
  const parent = { postMessage: (message: any) => output.push(message.payload) };
  class FakeWorker {
    onmessage!: (event: any) => void;
    onerror!: () => void;
    stopped = false;
    receive!: (event: any) => Promise<void>;
    constructor() {
      worker = this;
      runInNewContext(source, { self: {
        postMessage: (data: any) => { if (!this.stopped) this.onmessage({data}); },
        addEventListener: (_: string, callback: any) => { this.receive = callback; },
      } });
    }
    postMessage(data: any) { if (!this.stopped) void this.receive({data}); }
    terminate() { this.stopped = true; }
  }
  const html = extensionBroker({...exampleExtensionPack.extension,javascript}, "test");
  runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)![1], {
    Worker: FakeWorker, Blob: class { constructor(parts: string[]) { source = parts.join(""); } }, URL: {createObjectURL: () => "blob:test"},
    parent, setTimeout, clearTimeout, addEventListener: (_: string, callback: any) => { receive = callback; },
  });
  return { output, worker: () => worker, send: (payload: any, trusted = true) => receive({source:trusted ? parent : {},data:{channel:"test",payload}}) };
}
afterEach(() => { vi.useRealTimers(); });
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
  it("初期コードのawaitと5秒以上のAPI応答待ちを許可し、完了後に描画する", async () => {
    vi.useFakeTimers();
    const r = runtime("const rows = await app.call('history.read'); app.render('<p>'+rows.length+'</p>');");
    r.send({type:"init",data:{route:"/stats"},state:null});
    const call = r.output.find(message => message.type === "call"); expect(call.method).toBe("history.read");
    r.send({type:"api-pending",id:call.id});
    await vi.advanceTimersByTimeAsync(12000); expect(r.worker().stopped).toBe(false);
    r.send({type:"result",id:call.id,value:[{}]});
    await vi.advanceTimersByTimeAsync(0);
    expect(r.output).toContainEqual({type:"view",html:"<p>1</p>",css:"",route:"/stats"}); expect(r.output.some(message => message.type === "ready")).toBe(true);
    await vi.advanceTimersByTimeAsync(6000); expect(r.worker().stopped).toBe(false);
  });
  it("API待ち後もデータ更新の監視を再開し、未応答のハンドラーを停止する", async () => {
    vi.useFakeTimers();
    const r = runtime("app.onData(()=>new Promise(()=>{}));");
    r.send({type:"init",data:{},state:null}); await vi.advanceTimersByTimeAsync(0);
    r.send({type:"data",data:{}}); r.send({type:"api-pending",id:1});
    await vi.advanceTimersByTimeAsync(10000); expect(r.worker().stopped).toBe(false);
    r.send({type:"result",id:1,value:null});
    await vi.advanceTimersByTimeAsync(5000); expect(r.worker().stopped).toBe(true);
    expect(r.output.at(-1).message).toContain("時間内");
  });
  it("親画面以外からの待機通知では監視を解除しない", async () => {
    vi.useFakeTimers(); const r = runtime("app.onEvent(()=>new Promise(()=>{}));");
    r.send({type:"init",data:{},state:null}); await vi.advanceTimersByTimeAsync(0);
    r.send({type:"event",event:{token:"click"}}); r.send({type:"api-pending",id:1}, false);
    await vi.advanceTimersByTimeAsync(5000); expect(r.worker().stopped).toBe(true);
  });
});
