import { describe, expect, it, vi } from "vitest";
import { designReferenceGuide, designWorkspaceHtml, designWorkspaceScript } from "./designAuthoring";
import { designRequestPrompt, exampleDesignPack, parseDesignPack } from "./designPack";
import { createNativeViews, nativeViewForRoute } from "./extensionNativeViews";
import { extensionMarkup } from "./extensionRuntime";
import frontendDesign from "./designSkills/frontend-design/SKILL.md?raw";
import frontendDesignLicense from "./designSkills/frontend-design/LICENSE.txt?raw";
import { designRefinementGuide } from "./designSkill";
import { designAuthoringKit } from "./designAuthoringKit";

describe("外部AIへ渡す制作ガイド", () => {
  function run(route: string) {
    const render = vi.fn(), call = vi.fn().mockResolvedValue(null);
    let onData = () => {}, onEvent = async (_event: any) => {};
    const app = {data:{route}, render, call, escape:(value:string)=>value.replace(/</g,"&lt;"),
      onData:(handler:typeof onData)=>onData=handler, onEvent:(handler:typeof onEvent)=>onEvent=handler};
    new Function("app", designWorkspaceScript)(app);
    return {app, render, call, update:()=>onData(), event:(event: any)=>onEvent(event)};
  }
  it.each(["/", "/demo", "/extensions/current", "/works/101?title=test", "/stats", "/settings/play-status", "/settings/shortcut", "/settings/design"])("接続例が%sの正しい部品を描画する", route => {
    const {render} = run(route);
    const markup = extensionMarkup(render.mock.calls[0][0]);
    const slots = markup.querySelectorAll('[data-native-view]');
    expect(slots).toHaveLength(1);
    const view = nativeViewForRoute(route);
    expect(slots[0].getAttribute('data-native-view')).toBe(view === 'design' ? 'library' : view);
    expect(markup.querySelectorAll('button[data-event="navigate"]')).toHaveLength(4);
    const pack = parseDesignPack(JSON.stringify({...exampleDesignPack,extension:{...exampleDesignPack.extension,
      view:'workspace',permissions:['library.read','native.ui','route.open'],nativeRoutes:['/settings/shortcut'],
      html:designWorkspaceHtml,javascript:designWorkspaceScript}}));
    const native = createNativeViews(pack.extension,async()=>({$destroy(){}}),undefined,view === 'design');
    try {
      expect(native.prepare(extensionMarkup(pack.extension.html),'',route,'dark',[101])).toBe(true);
      // The host changes the worker's library slot to its trusted editor slot.
      if (view === 'design') slots[0].setAttribute('data-native-view','design');
      expect(native.prepare(markup,'',route,'dark',[101])).toBe(true);
    } finally { native.destroy(); }
  });
  it("ルート更新で再描画し、実操作から移動を1回呼び、失敗は表示する", async () => {
    const fixture = run('/');
    fixture.app.data.route = '/stats'; fixture.update();
    expect(extensionMarkup(fixture.render.mock.calls.at(-1)![0]).querySelector('[data-native-view]')?.getAttribute('data-native-view')).toBe('stats');
    expect(fixture.call).not.toHaveBeenCalled();
    const event = {type:'click',name:'navigate',id:'/settings/play-status',token:'gesture'};
    await fixture.event(event);
    expect(fixture.call).toHaveBeenCalledTimes(1);
    expect(fixture.call).toHaveBeenCalledWith('route.open',{route:event.id},event.token);
    fixture.call.mockRejectedValueOnce(new Error('<操作できません>'));
    await fixture.event(event);
    const alert = extensionMarkup(fixture.render.mock.calls.at(-1)![0]).querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('<操作できません>');
    expect(alert?.children).toHaveLength(0);
    const failedView = extensionMarkup(fixture.render.mock.calls.at(-1)![0]);
    expect(failedView.querySelectorAll('button[data-event="navigate"]')).toHaveLength(4);
    expect(failedView.querySelector('[data-native-view]')?.getAttribute('data-native-view')).toBe('stats');
  });
  it("参考の表示範囲・標準部品・タイトルバーを説明し、選んだ全文を保持する", () => {
    const reference = {...exampleDesignPack,extension:{...exampleDesignPack.extension,view:'workspace' as const,nativeLayout:'folio' as const,nativeRoutes:['/settings/shortcut' as const]}};
    const prompt = designRequestPrompt('詳細の表紙とプレイ記録を作り直す', reference);
    expect(prompt).toContain('構造はfolio');
    expect(prompt).toContain('キー設定の差し替えは有効');
    expect(prompt).toContain('タイトルバーはアプリの標準バー');
    expect(prompt).toContain(JSON.stringify(reference,null,2));
    expect(designReferenceGuide(exampleDesignPack)).toContain('専用画面だけのpage');
    expect(prompt).toContain('外枠だけを祖先');
    expect(prompt).toContain('.journal-calendar');
    expect(prompt).toContain('.session-bulk-apply');
    expect(prompt).toContain('参考CSSの:host色変数が残るとそちらが優先');
  });
  it("参考なしは構成と色を指定する短い依頼文を作る", () => {
    const prompt = designRequestPrompt('新しく設計する');
    expect(prompt).toContain('要望: 新しく設計する');
    expect(prompt).toContain('launcherg-design');
    expect(prompt).toContain('`json` のコードブロック');
    expect(prompt).not.toContain(designWorkspaceScript);
    expect(prompt).not.toContain('参考の実装');
    expect(prompt).not.toContain(exampleDesignPack.name);
    expect(prompt).not.toContain('exePath');
  });
  it("参考ありでは同梱スキルと許諾、全画面・両テーマの点検を渡す", () => {
    const prompt = designRequestPrompt('機能を保って全画面を刷新する', exampleDesignPack);
    expect(prompt).toContain(frontendDesign.replace(/^---[\s\S]*?---\s*/, '').trim());
    expect(prompt).toContain(frontendDesignLicense.trim());
    expect(prompt).toContain('dbd4588f9e1033efb41dad4bef2f7947c8993d44');
    for (const surface of ['外枠:', 'ホーム:', '個別ゲームの概要:', '個別ゲームの記録:', '個別ゲームのメモ:', '個別ゲームのスクリーンショット:', 'プレイ記録ページ:', '状態編集ページ:', 'キー設定ページ:', 'デザインページ:', '共通の細部:']) expect(prompt).toContain(surface);
    expect(prompt).toContain('ライト/ダークは背景色だけでなく画像フィルター');
    expect(prompt).toContain('対象内の未着手行を埋めてから');
    expect(prompt).toContain('メモ編集やbody上のメニューは対象外');
    expect(prompt).toContain('surfacesの各CSSでBig Picture');
    expect(prompt).toContain('surfaces.tooltip');
    expect(prompt).toContain('ユーザーの要望・このアプリの機能契約・JSON出力形式を優先');
  });
  it("frontend-designの後に短い批評指針を渡し、修正してから検証する", () => {
    const prompt = designRequestPrompt('機能を保持して再設計', exampleDesignPack);
    const kit = JSON.parse(designAuthoringKit('機能を保持して再設計', exampleDesignPack));
    expect(prompt).toContain(designRefinementGuide);
    expect(kit.request).toBe(prompt);
    expect(prompt.indexOf(designRefinementGuide)).toBeGreaterThan(prompt.indexOf('--- 指針終わり ---'));
    const steps = kit.protocol.workflow.map((step: { id: string }) => step.id);
    expect(steps.indexOf('critique')).toBeGreaterThan(steps.indexOf('implement'));
    expect(steps.indexOf('critique')).toBeLessThan(steps.indexOf('preflight'));
  });
});
