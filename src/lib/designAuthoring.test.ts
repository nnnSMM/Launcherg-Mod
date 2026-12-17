import { describe, expect, it, vi } from "vitest";
import { designWorkspaceHtml, workspaceScript } from "./designWorkspace";
import { exampleDesignPack, parseDesignPack } from "./designPack";
import { createNativeViews, nativeViewForRoute } from "./extensionNativeViews";
import { extensionMarkup } from "./extensionRuntime";
const designWorkspaceScript = workspaceScript(true);

describe("アプリが組み立てるデザインの画面接続", () => {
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
});
