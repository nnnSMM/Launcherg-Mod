import type { DesignExtension } from "./designPack";
import { loadComponentWithDeadline } from "./componentLoader";

export type NativeViewName = "library" | "work" | "stats" | "play-status" | "shortcuts" | "design";
type MountedView = { $destroy(): void };
type MountView = (name: NativeViewName, target: HTMLElement, id: number, signal: AbortSignal, route: string) => Promise<MountedView>;

export function nativeViewForRoute(route: string): NativeViewName | null {
  if (["/", "/demo", "/extensions/current"].includes(route)) return "library";
  if (/^\/works\/\d+(?:\?.*)?$/.test(route)) return "work";
  return ({"/stats":"stats", "/settings/play-status":"play-status", "/settings/shortcut":"shortcuts", "/settings/design":"design"} as const)[route] ?? null;
}

const mountView: MountView = async (name, target, id, signal, route) => {
  const module = name === "library" ? import("@/views/Home.svelte") : name === "work" ? import("@/views/Work.svelte") : name === "stats" ? import("@/views/Stats.svelte") : name === "play-status" ? import("@/views/PlayStatusBulkEditor.svelte") : name === "design" ? import("@/views/DesignStudio.svelte") : import("@/views/Settings.svelte");
  const [{default:View}, {default:Tabs}, {routeLoaded}, {get}, {querystring}] = await loadComponentWithDeadline(() => Promise.all([module, import("@/components/Tab/ATabList.svelte"), import("@/store/tabs"), import("svelte/store"), import("svelte-spa-router")]), `extension.native.${name}`);
  if (signal.aborted) throw new Error("標準部品の表示を終了しました。");
  const frame = document.createElement("div"), tabTarget = document.createElement("div"), viewTarget = document.createElement("div");
  frame.className = "session-layout native-frame"; tabTarget.className = "desktop-tabs"; viewTarget.className = "desktop-content"; frame.append(tabTarget, viewTarget); target.append(frame);
  if (route !== "/extensions/current") routeLoaded(new CustomEvent("routeLoaded", {detail:{location:route, querystring:get(querystring) ?? "", component:View, name:name, route:route, params:name === "work" ? {id:String(id)} : null}}));
  const tabs = new Tabs({target:tabTarget});
  let view: MountedView;
  try {
    const props = name === "library" ? {collectionLayout:true} : name === "work" ? {params:{id:String(id)}, sectioned:true} : name === "shortcuts" || name === "design" ? {} : {sectioned:true};
    view = new View({target:viewTarget, props} as any);
  } catch (error) { tabs.$destroy(); frame.remove(); throw error; }
  return {$destroy() { view.$destroy(); tabs.$destroy(); frame.remove(); }};
};

// Native components own their events and data. Only their presentation is exposed
// to the extension; paths, memo contents, settings and IPC never enter the Worker.
export function createNativeViews(extension: DesignExtension, mount: MountView = mountView, onError: (message:string)=>void = () => {}, trustedEditor = false, onStatus: (status: "loading" | "ready") => void = () => {}) {
  let current: {key:string; host:HTMLElement; base:HTMLStyleElement; custom:HTMLStyleElement; view?:MountedView; disposed:boolean; abort:AbortController} | null = null;
  let disposed = false, queued = false;
  let focus: HTMLElement | null = null;
  const disposeCurrent = () => { if (current) { current.disposed = true; current.abort.abort(); current.view?.$destroy(); current = null; } };
  const syncStyles = () => {
    if (!current || disposed) return;
    // Chromium's CSSOM can drop the var() mask shorthand during serialization.
    // Restore it for bundled Uno icons without accepting URLs from the Worker.
    current.base.textContent = Array.from(document.styleSheets).map(sheet => {
      try { return Array.from(sheet.cssRules, rule => rule.cssText).join("\n"); } catch { return ""; }
    }).join("\n") + "\n:host{display:block;height:100%;min-height:0} .native-content,.native-frame{height:100%;min-height:0} .native-frame{display:grid;grid-template-rows:auto minmax(0,1fr)} .desktop-content{height:100%;min-height:0;min-width:0} [class*=i-material-symbols-],[class*=i-iconoir-]{mask:var(--un-icon) no-repeat;mask-size:100% 100%}";
  };
  const scheduleStyles = () => { if (!queued) { queued = true; queueMicrotask(() => { queued = false; syncStyles(); }); } };
  const observer = new MutationObserver(scheduleStyles);
  observer.observe(document.head, {childList:true, subtree:true, characterData:true});
  document.addEventListener("load", scheduleStyles, true);
  return {
    prepare(fragment: DocumentFragment, css: string, route: string, theme: string, registeredIds: number[]) {
      focus = current?.host.shadowRoot?.activeElement as HTMLElement | null;
      const slots = Array.from(fragment.querySelectorAll<HTMLElement>("[data-native-view]"));
      if (slots.length > 1) throw new Error("標準画面部品は1画面につき1つ配置してください。");
      const slot = slots[0];
      if (!slot) { disposeCurrent(); onStatus("ready"); return; }
      if (!trustedEditor && (!extension.permissions.includes("native.ui") || !extension.permissions.includes("library.read"))) throw new Error("標準画面部品にはnative.uiとlibrary.readの許可が必要です。");
      const name = nativeViewForRoute(route);
      if (trustedEditor ? name !== "design" : name === "design") throw new Error("AIデザイン編集はアプリが表示します。");
      if (!name || slot.dataset.nativeView !== name) throw new Error("標準画面部品は現在のアプリ画面に対応する種類を指定してください。");
      const id = name === "work" ? Number(route.split("/works/")[1].split("?")[0]) : 0;
      if (name === "work" && !registeredIds.includes(id)) throw new Error("登録済み作品だけを標準部品で開けます。");
      const key = `${name}:${id}`;
      if (current?.key === key) { current.host.className = slot.className; slot.replaceWith(current.host); }
      else {
        disposeCurrent(); slot.replaceChildren(); slot.removeAttribute("data-event");
        const root = slot.attachShadow({mode:"open"});
        const base = document.createElement("style"), custom = document.createElement("style"), target = document.createElement("div"); target.className = "native-content";
        root.append(base, custom, target);
        const entry = {abort:new AbortController(), key, host:slot, base, custom, disposed:false, view:undefined as MountedView | undefined};
        current = entry;
        onStatus("loading");
        void mount(name, target, id, entry.abort.signal, route).then(view => {
          if (entry.disposed || disposed) view.$destroy(); else { entry.view = view; syncStyles(); onStatus("ready"); }
        }).catch(error => { if (!entry.disposed && !disposed) { const message = `標準画面を読み込めませんでした。${error instanceof Error ? error.message : ""}`; target.textContent = message; target.setAttribute("role", "alert"); onError(message); } });
      }
      current!.host.dataset.theme = theme;
      current!.custom.textContent = css;
      syncStyles();
    },
    restoreFocus() { if (focus?.isConnected) focus.focus({preventScroll:true}); focus = null; },
    destroy() { disposed = true; disposeCurrent(); observer.disconnect(); document.removeEventListener("load", scheduleStyles, true); focus = null; },
  };
}
