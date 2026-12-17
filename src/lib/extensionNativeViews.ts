import type { DesignExtension, NativeLayout } from "./designPack";
import { loadComponentWithDeadline } from "./componentLoader";
import { NATIVE_PRESENTATION_CONTEXT } from "./nativePresentation";
import { nativeDesignFoundation, nativeStyleLayers } from "./nativeDesignFoundation";
import { nativeComponentStyles } from "./nativeComponentStyles";
import scrollbarStyles from "@/scrollbars.css?raw";
import sessionHomeLayout from "./sessionHomeLayout.css?raw";
import { setupGlobalTooltips } from "./tooltip";

export type NativeViewName = "library" | "work" | "stats" | "play-status" | "shortcuts" | "design";
type MountedView = { $destroy(): void };
type MountView = (name: NativeViewName, target: HTMLElement, id: number, signal: AbortSignal, route: string, layout?: NativeLayout) => Promise<MountedView>;

export function nativeViewForRoute(route: string): NativeViewName | null {
  if (["/", "/demo", "/extensions/current"].includes(route)) return "library";
  if (/^\/works\/\d+(?:\?.*)?$/.test(route)) return "work";
  return ({"/stats":"stats", "/settings/play-status":"play-status", "/settings/shortcut":"shortcuts", "/settings/design":"design"} as const)[route] ?? null;
}

const mountView: MountView = async (name, target, id, signal, route, layout) => {
  const restored = layout && layout !== "session";
  const independent = layout === "pulse" || layout === "shiori";
  const desktopLayout = layout === "folio" ? "atelier" : layout;
  const sessioned = !restored || layout === "folio" || independent;
  const module = name === "library" ? layout === "shiori" ? import("@/views/ShioriLibrary.svelte") : independent ? import("@/views/PulseLibrary.svelte") : restored ? import("@/views/RestoredLibrary.svelte") : import("@/views/Home.svelte") : name === "work" ? import("@/views/Work.svelte") : name === "stats" ? import("@/views/Stats.svelte") : name === "play-status" ? import("@/views/PlayStatusBulkEditor.svelte") : name === "design" ? import("@/views/DesignStudio.svelte") : import("@/views/Settings.svelte");
  const [{default:View}, {default:Tabs}, {routeLoaded}, {get}, {querystring}, workspace] = await loadComponentWithDeadline(() => Promise.all([module, import("@/components/Tab/ATabList.svelte"), import("@/store/tabs"), import("svelte/store"), import("svelte-spa-router"), layout === "shiori" ? import("@/components/UI/ShioriWorkspace.svelte") : independent ? import("@/components/UI/PulseWorkspace.svelte") : restored ? import("@/components/UI/NativeWorkspace.svelte") : Promise.resolve(null)]), `extension.native.${name}`);
  if (signal.aborted) throw new Error("標準部品の表示を終了しました。");
  if (route !== "/extensions/current") routeLoaded(new CustomEvent("routeLoaded", {detail:{location:route, querystring:get(querystring) ?? "", component:View, name:name, route:route, params:name === "work" ? {id:String(id)} : null}}));
  const props = name === "library" ? independent ? {} : restored ? {layout:desktopLayout, folio:layout === "folio"} : {collectionLayout:true} : name === "work" ? {params:{id:String(id)}, sectioned:sessioned, presentation:layout} : name === "shortcuts" || name === "design" ? {} : {sectioned:sessioned, journal:layout === "folio" || independent};
  const context = new Map([[NATIVE_PRESENTATION_CONTEXT, target]]);
  if (workspace) {
    const Workspace = workspace.default as import("svelte").ComponentType;
    return new Workspace({target, context, props:independent ? {component:View, viewProps:props, viewName:name} : {layout:desktopLayout!, folio:layout === "folio", component:View, viewProps:props}});
  }
  const frame = document.createElement("div"), tabTarget = document.createElement("div"), viewTarget = document.createElement("div");
  frame.className = "session-layout native-frame"; tabTarget.className = "desktop-tabs"; viewTarget.className = "desktop-content"; frame.append(tabTarget, viewTarget); target.append(frame);
  const tabs = new Tabs({target:tabTarget});
  let view: MountedView;
  try {
    view = new View({target:viewTarget, context, props} as any);
  } catch (error) { tabs.$destroy(); frame.remove(); throw error; }
  return {$destroy() { view.$destroy(); tabs.$destroy(); frame.remove(); }};
};

// Native components own their events and data. Only their presentation is exposed
// to the extension; paths, memo contents, settings and IPC never enter the Worker.
export function createNativeViews(extension: DesignExtension, mount: MountView = mountView, onError: (message:string)=>void = () => {}, trustedEditor = false) {
  let current: {key:string; route:string; host:HTMLElement; target:HTMLElement; base:HTMLStyleElement; custom:HTMLStyleElement; view?:MountedView; disposed:boolean; abort:AbortController; cleanupTooltips:()=>void} | null = null;
  let disposed = false, queued = false;
  let focus: HTMLElement | null = null;
  let scrollPositions: {element:HTMLElement; left:number; top:number}[] = [];
  const disposeCurrent = () => { contentObserver.disconnect(); scrollPositions = []; if (current) { current.disposed = true; current.abort.abort(); current.view?.$destroy(); current.cleanupTooltips(); current = null; } };
  const syncStyles = () => {
    if (!current || disposed) return;
    // Chromium's CSSOM can drop the var() mask shorthand during serialization.
    // Restore it for bundled Uno icons without accepting URLs from the Worker.
    // Some environments expose sheets from a reinserted Shadow DOM through
    // document.styleSheets. Never copy our own generated/native styles back in.
    const documentSheets = new Set(Array.from(document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>("style,link[rel~=stylesheet]")).map(node => node.sheet));
    const layers = Array.from(document.styleSheets).filter(sheet => documentSheets.has(sheet)).map(sheet => {
      try { return nativeStyleLayers(sheet.cssRules); } catch { return {utilities: "", components: ""}; }
    });
    const css = "@layer launcherg-utilities,launcherg-native-foundation;\n@layer launcherg-utilities{" + layers.map(layer => layer.utilities).join("\n") + "}\n" + nativeDesignFoundation(extension.nativeLayout) + "\n" + layers.map(layer => layer.components).join("\n") + "\n" + nativeComponentStyles(current.target) + "\n:host{display:block;height:100%;min-height:0} .native-content,.native-frame{height:100%;min-height:0} .native-frame{display:grid;grid-template-rows:auto minmax(0,1fr)} .desktop-content{height:100%;min-height:0;min-width:0} [class*=i-material-symbols-],[class*=i-iconoir-],[class*=\"i-material-symbols:\"],[class*=\"i-iconoir:\"]{mask:var(--un-icon) no-repeat;mask-size:100% 100%}";
    const styledCss = css + ((extension.nativeLayout === "pulse" || extension.nativeLayout === "shiori") ? "" : "\n" + sessionHomeLayout);
    if (current.base.textContent !== styledCss) current.base.textContent = styledCss;
  };
  const scheduleStyles = () => { if (!queued) { queued = true; queueMicrotask(() => { queued = false; syncStyles(); }); } };
  const observer = new MutationObserver(scheduleStyles);
  // Conditional children (such as the daily heatmap) arrive after IPC, without
  // changing document.head. Include their current scoped CSS when they appear.
  const contentObserver = new MutationObserver(scheduleStyles);
  observer.observe(document.head, {childList:true, subtree:true, characterData:true});
  document.addEventListener("load", scheduleStyles, true);
  return {
    setRoute(route: string) {
      if (current && current.route !== route) disposeCurrent();
    },
    prepare(fragment: DocumentFragment, css: string, route: string, theme: string, registeredIds: number[], collectionPending = false) {
      focus = current?.host.shadowRoot?.activeElement as HTMLElement | null;
      // Reusing the host moves it through a detached fragment. Preserve native
      // scrolling (including editor/text fields) as well as SimpleBar offsets.
      const scrollElements = current ? [current.target, ...current.target.querySelectorAll<HTMLElement>("*")] : [];
      scrollPositions = scrollElements.filter(element => element.scrollLeft || element.scrollTop)
        .map(element => ({element, left:element.scrollLeft, top:element.scrollTop}));
      const slots = Array.from(fragment.querySelectorAll<HTMLElement>("[data-native-view]"));
      if (slots.length > 1) throw new Error("標準画面部品は1画面につき1つ配置してください。");
      const slot = slots[0];
      if (!slot) { disposeCurrent(); return true; }
      if (!trustedEditor && (!extension.permissions.includes("native.ui") || !extension.permissions.includes("library.read"))) throw new Error("標準画面部品にはnative.uiとlibrary.readの許可が必要です。");
      const name = nativeViewForRoute(route);
      if (name === "library" && (extension.nativeLayout ?? "session") === "session" && slot.parentElement?.classList.contains("session-design-browser")) slot.classList.add("session-home-native");
      if (trustedEditor ? name !== "design" : name === "design") throw new Error("デザイン編集はアプリが表示します。");
      if (!name || slot.dataset.nativeView !== name) throw new Error("標準画面部品は現在のアプリ画面に対応する種類を指定してください。");
      const id = name === "work" ? Number(route.split("/works/")[1].split("?")[0]) : 0;
      if (name === "work" && !registeredIds.includes(id)) {
        if (!collectionPending) throw new Error("登録済み作品だけを標準部品で開けます。");
        disposeCurrent(); slot.replaceChildren(); slot.removeAttribute("data-event");
        return false;
      }
      const key = `${name}:${id}`;
      if (current?.key === key) { current.host.className = slot.className; slot.replaceWith(current.host); }
      else {
        disposeCurrent(); slot.replaceChildren(); slot.removeAttribute("data-event");
        const root = slot.attachShadow({mode:"open"});
        const base = document.createElement("style"), custom = document.createElement("style"), target = document.createElement("div"); target.className = "native-content";
        root.append(base, custom, target);
        const entry = {abort:new AbortController(), key, route, host:slot, target, base, custom, disposed:false, view:undefined as MountedView | undefined, cleanupTooltips:setupGlobalTooltips(root)};
        current = entry;
        contentObserver.observe(target, {childList:true, subtree:true, attributes:true, attributeFilter:["class"]});
        void mount(name, target, id, entry.abort.signal, route, extension.nativeLayout).then(view => {
          if (entry.disposed || disposed) view.$destroy(); else { entry.view = view; syncStyles(); }
        }).catch(error => { if (!entry.disposed && !disposed) { const message = `標準画面を読み込めませんでした。${error instanceof Error ? error.message : ""}`; target.textContent = message; target.setAttribute("role", "alert"); onError(message); } });
      }
      current!.host.dataset.theme = theme;
      current!.custom.textContent = css + "\n" + scrollbarStyles;
      syncStyles();
      return true;
    },
    restoreFocus() {
      for (const {element, left, top} of scrollPositions) {
        if (element.isConnected) { element.scrollLeft = left; element.scrollTop = top; }
      }
      scrollPositions = [];
      if (focus?.isConnected) focus.focus({preventScroll:true}); focus = null;
    },
    destroy() { disposed = true; disposeCurrent(); observer.disconnect(); document.removeEventListener("load", scheduleStyles, true); focus = null; },
  };
}
