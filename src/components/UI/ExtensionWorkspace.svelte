<script lang="ts">
  import { onMount, createEventDispatcher } from "svelte";
  import { get } from "svelte/store";
  import { location, push } from "svelte-spa-router";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { theme } from "@/store/theme";
  import { launchGame } from "@/store/startProcessMap";
  import { commandGetAllCollectionElementDailyPlayTimes, commandUpdateElementLike, commandUpdateElementPlayStatus } from "@/lib/command";
  import { workPath } from "@/lib/routeHelper";
  import { editExtension, showStandardWorkspace } from "@/lib/extensionNavigation";
  import { replaceExtensionView } from "@/lib/extensionRender";
  import { createNativeViews } from "@/lib/extensionNativeViews";
  import scrollbarStyles from "@/scrollbars.css?raw";
  import sessionHomeLayout from "@/lib/sessionHomeLayout.css?raw";
  import { extensionBroker, extensionCss, extensionMarkup } from "@/lib/extensionRuntime";
  import { callExtensionApi, extensionData, loadExtensionState, withExtensionApiDeadline } from "@/lib/extensionApi";
  import { handleExternalLink } from "@/lib/utils";
  import { setupGlobalTooltips } from "@/lib/tooltip";
  import type { DesignExtension } from "@/lib/designPack";
  import type { PlayStatus } from "@/lib/types";
  export let extension: DesignExtension;
  export let editor = false;
  const dispatch = createEventDispatcher<{ failure: void }>();
  const loading = sidebarCollectionElements.loading;
  const collectionError = sidebarCollectionElements.error;
  let hostElement: HTMLElement;
  let shadow: ShadowRoot;
  let frame: HTMLIFrameElement;
  let ready = false;
  let stopped = false;
  let disposed = false;
  let error = "";
  let status = "拡張を起動しています…";
  let startTimer: ReturnType<typeof setTimeout>;
  const channel = crypto.randomUUID();
  const gestures = new Map<string, number>();
  let composing = false;
  let pendingView: { html: string; css: string; route: string } | null = null;
  let loadingView: { html: string; css: string; route: string } | null = null;
  let editorView: { html: string; css: string; route: string } | undefined;
  const nativeViews = createNativeViews(extension, undefined, message => {
    if (editor) dispatch("failure"); else fail(message);
  }, editor);
  const editorFallback = '<main class="design-editor-native" data-native-view="design"></main>';
  let requests = 0;
  let rateStart = Date.now();
  let rate = 0;
  const send = (payload: unknown) => { if (!stopped) frame?.contentWindow?.postMessage({ channel, payload }, "*"); };
  $: snapshot = extensionData(extension, $sidebarCollectionElements, $location, $theme, $loading, $collectionError);
  $: if (ready && !stopped) send({ type: "data", data: snapshot });
  $: if (editor && shadow) refreshEditorTheme(snapshot.theme);
  $: if (shadow && !stopped) refreshLoadingView(snapshot);
  function refreshLoadingView(_snapshot: typeof snapshot) {
    const view = loadingView && (pendingView ?? loadingView);
    if (view) {
      try { render(view.html, view.css, view.route); }
      catch (cause) { fail(cause instanceof Error ? cause.message : "拡張を表示できませんでした。"); }
    }
  }
  function refreshEditorTheme(_theme: string) {
    const view = pendingView ?? editorView;
    if (view) render(view.html, view.css, view.route);
  }
  const fail = (message: string) => {
    if (disposed || stopped) return;
    composing = false;
    pendingView = null;
    loadingView = null;
    error = message.slice(0, 500); stopped = true; ready = false; status = "";
    if (editor) {
      // Keep the host editor and its draft usable when generated code fails.
      try { render(editorFallback); } catch { dispatch("failure"); }
    } else nativeViews.destroy();
    frame?.remove(); clearTimeout(startTimer); gestures.clear();
  };
  function render(html: string, css = "", route = snapshot.route) {
    if (route !== get(location)) return;
    if (composing) { pendingView = { html, css, route }; return; }
    const fragment = extensionMarkup(html);
    if (editor) {
      const slots = fragment.querySelectorAll<HTMLElement>("[data-native-view]");
      if (!slots.length) return;
      if (slots.length !== 1) throw new Error("編集画面の標準部品は1つだけ配置してください。");
      slots[0].dataset.nativeView = "design";
    }
    if (!extension.permissions.includes("library.read")) fragment.querySelectorAll("img").forEach(image => image.remove());
    else for (const image of fragment.querySelectorAll<HTMLImageElement>("img[data-work-id]")) {
      const work = get(sidebarCollectionElements).find(work => work.id === Number(image.dataset.workId));
      image.src = work?.thumbnail ? `${convertFileSrc(work.thumbnail)}?v=${work.updatedAt}` : "/images/dummy_thumbnail.svg";
      image.loading = "lazy";
      image.addEventListener("error", () => { image.src = "/images/dummy_thumbnail.svg"; }, { once: true });
    }
    const style = document.createElement("style");
    style.textContent = `:host{display:block;min-width:0;color:inherit;font:14px/1.6 system-ui}*{box-sizing:border-box}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:not-allowed;opacity:.5}img{max-width:100%}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid currentColor;outline-offset:3px}` + extensionCss(extension.css + css) + "\n" + scrollbarStyles + "\n" + sessionHomeLayout;
    const mounted = nativeViews.prepare(fragment, style.textContent, route, snapshot.theme, get(sidebarCollectionElements).map(work => work.id), get(loading) || get(collectionError) !== null);
    loadingView = mounted ? null : { html, css, route };
    if (!mounted) {
      const slot = fragment.querySelector<HTMLElement>("[data-native-view]")!;
      const notice = document.createElement("p");
      const loadError = get(collectionError);
      notice.setAttribute("role", loadError ? "alert" : "status");
      notice.textContent = loadError ?? "ゲーム情報を読み込んでいます…";
      slot.append(notice);
      if (loadError) {
        const retry = document.createElement("button");
        retry.textContent = "再読み込み";
        retry.addEventListener("click", () => { void sidebarCollectionElements.load().catch(() => {}); });
        slot.append(retry);
      }
    }
    replaceExtensionView(shadow, style, fragment);
    nativeViews.restoreFocus();
    if (editor) editorView = { html, css, route };
  }
  function handleEvent(event: Event, type = event.type) {
    if (!event.isTrusted || !ready || stopped) return;
    if (event.composedPath().some(node => node instanceof Element && node.hasAttribute("data-native-view"))) return;
    const control = (event.target as Element)?.closest<HTMLElement>("[data-event]");
    if (!control || !shadow.contains(control)) return;
    if (type === "input" && (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) || !control.hasAttribute("data-live") || composing || (event as InputEvent).isComposing)) return;
    if (type === "click" && control.matches("input,select,textarea")) return;
    if (type === "click") event.preventDefault();
    const token = crypto.randomUUID();
    for (const [key, expires] of gestures) if (expires < Date.now()) gestures.delete(key);
    if (gestures.size >= 100) gestures.delete(gestures.keys().next().value!);
    gestures.set(token, Date.now() + 5000);
    const input = control as HTMLInputElement;
    send({ type: "event", event: { type, name: control.dataset.event, id: control.dataset.id ?? "", value: input.value ?? "", checked: input.checked ?? false, token } });
  }
  function composition(event: CompositionEvent) {
    composing = event.type === "compositionstart";
    if (!composing) {
      handleEvent(event, "input");
      if (pendingView) {
        const view = pendingView;
        pendingView = null;
        try { render(view.html, view.css, view.route); }
        catch (cause) { fail(cause instanceof Error ? cause.message : "拡張を表示できませんでした。"); }
      }
    }
  }
  const host = {
    collection: () => get(sidebarCollectionElements),
    consumeGesture(token: unknown) { const expires = typeof token === "string" ? gestures.get(token) : undefined; if (!expires || expires < Date.now()) return false; gestures.delete(token as string); return true; },
    history: commandGetAllCollectionElementDailyPlayTimes,
    openWork: (id: number) => { const work = get(sidebarCollectionElements).find(work => work.id === id)!; void push(workPath(id, work.gamename)); },
    openRoute: (route: string) => { void push(__PUBLIC_DEMO_BUILD__ && route === "/" ? "/demo" : route); },
    launch: (id: number) => launchGame(id, false),
    openHelp: () => { void handleExternalLink("https://github.com/nnnSMM/Launcherg-Mod/blob/main/USAGE.md"); },
    async update(ids: number[], status?: PlayStatus, liked?: boolean) {
      let updated = 0;
      try { for (const id of ids) { if (stopped) throw new Error("拡張を終了しました。"); if (status !== undefined) await commandUpdateElementPlayStatus(id, status); if (liked !== undefined) { if (stopped) throw new Error("拡張を終了しました。"); await commandUpdateElementLike(id, liked); } updated++; } }
      catch { throw new Error(`${updated}件の更新後に保存が失敗しました。標準画面で状態を確認してください。`); }
      finally { await sidebarCollectionElements.refetch(); }
    },
  };
  onMount(() => {
    shadow = hostElement.attachShadow({ mode: "open" });
    const unsubscribeRoute = location.subscribe(route => {
      nativeViews.setRoute(route);
      loadingView = null;
      pendingView = null;
      composing = false;
    });
    for (const type of ["click", "change", "input"]) shadow.addEventListener(type, handleEvent);
    shadow.addEventListener("compositionstart", composition as EventListener);
    shadow.addEventListener("compositionend", composition as EventListener);
    const cleanupTooltips = setupGlobalTooltips(shadow);
    const receive = async (event: MessageEvent) => {
      if (stopped || event.source !== frame?.contentWindow || event.data?.channel !== channel) return;
      if (Date.now() - rateStart >= 1000) { rateStart = Date.now(); rate = 0; }
      if (++rate > 100) { fail("拡張からの通信が多すぎるため停止しました。"); return; }
      const message = event.data.payload;
      if (!message || typeof message !== "object") return;
      try {
        if (message.type === "broker-ready") { send({ type: "init", data: snapshot, state: loadExtensionState(extension.id) }); }
        else if (message.type === "ready") { ready = true; status = ""; clearTimeout(startTimer); }
        else if (message.type === "view") { if (typeof message.html !== "string" || typeof message.route !== "string" || message.css !== undefined && typeof message.css !== "string") throw new Error("拡張の描画にはHTML・CSS・表示ルートが必要です。"); render(message.html, message.css, message.route); }
        else if (message.type === "error") fail(typeof message.message === "string" ? message.message : "拡張の実行中にエラーが起きました。");
        else if (message.type === "call" && Number.isSafeInteger(message.id)) {
          if (requests >= 16) { send({ type: "result", id: message.id, error: "同時に実行できる操作は16件までです。" }); return; }
          requests++;
          clearTimeout(startTimer);
          send({ type: "api-pending", id: message.id });
          try { const value = await withExtensionApiDeadline(callExtensionApi(extension, host, message.method, message.args, message.token), () => fail("操作の応答がありません。標準画面で結果を確認してください。")); if (!disposed) send({ type: "result", id: message.id, value }); }
          catch (cause) { if (!disposed) send({ type: "result", id: message.id, error: cause instanceof Error ? cause.message : "操作を完了できませんでした。" }); }
          finally { requests--; if (!disposed && !stopped && !ready && requests === 0) startTimer = setTimeout(() => fail("拡張の起動が完了しませんでした。"), 7000); }
        }
      } catch (cause) { fail(cause instanceof Error ? cause.message : "拡張を表示できませんでした。"); }
    };
    window.addEventListener("message", receive);
    try {
      if (editor) render(editorFallback);
      render(extension.html);
      frame = document.createElement("iframe"); frame.title = "拡張の実行環境"; frame.hidden = true;
      frame.setAttribute("sandbox", "allow-scripts"); frame.srcdoc = extensionBroker(extension, channel);
      hostElement.append(frame); startTimer = setTimeout(() => fail("拡張を開始できませんでした。JavaScriptや実行環境を確認してください。"), 7000);
      if (get(loading)) void sidebarCollectionElements.load().catch(() => {});
    } catch (cause) { fail(cause instanceof Error ? cause.message : "拡張を開始できませんでした。"); }
    return () => {
      disposed = true; stopped = true; ready = false; clearTimeout(startTimer); gestures.clear(); pendingView = null; loadingView = null;
      unsubscribeRoute();
      cleanupTooltips();
      window.removeEventListener("message", receive); frame?.remove(); nativeViews.destroy();
      for (const type of ["click", "change", "input"]) shadow.removeEventListener(type, handleEvent);
      shadow.removeEventListener("compositionstart", composition as EventListener);
      shadow.removeEventListener("compositionend", composition as EventListener);
    };
  });
</script>

<section class="extension-workspace" aria-label="デザインワークスペース">
  {#if error && !editor}<div class="extension-controls"><button on:click={() => void showStandardWorkspace()}>標準画面を表示</button><button on:click={() => void editExtension()}>デザインを編集</button></div>{/if}
  {#if status && !editor}<p role="status">{status}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  <div class="extension-output" data-theme={$theme} bind:this={hostElement} />
</section>

<style>
  .extension-workspace { display:flex; flex-direction:column; height:100%; min-height:0; background:rgb(var(--color-bg-primary)); color:rgb(var(--color-text-primary)); }
  .extension-controls { display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; padding:8px 12px; flex-shrink:0; border-bottom:1px solid var(--color-border-primary); font:11px/1.6 system-ui; background:rgb(var(--color-bg-secondary)); }
  button { padding:4px 8px; border:1px solid var(--color-border-primary); color:inherit; background:transparent; border-radius:4px; cursor:pointer; }
  button:focus-visible { outline:2px solid rgb(var(--color-accent-accent)); }
  p { padding:12px; }
  .extension-output { flex:1; min-height:0; overflow:auto; contain:strict; isolation:isolate; position:relative; }
</style>
