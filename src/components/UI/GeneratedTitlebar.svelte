<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import type { DesignTitlebar } from "@/lib/designPack";
  import { titlebarMarkup, type TitlebarAction } from "@/lib/designTitlebar";
  import { shouldStartTitlebarDrag } from "@/lib/titlebarDrag";
  import { hideTooltip, setupGlobalTooltips } from "@/lib/tooltip";
  import Icon from "/icon.png";
  export let definition: DesignTitlebar;
  export let theme: "dark" | "light";
  export let canGoBack = false;
  export let canGoForward = false;
  export let isMaximized = false;
  export let updateAvailable = false;
  export let suppressCloseHover = false;
  const dispatch = createEventDispatcher<{ action: TitlebarAction; drag: void; failure: void }>();
  let shadow: ShadowRoot | undefined;
  let installed: DesignTitlebar | undefined;
  function mount(node: HTMLElement) {
    shadow = node.attachShadow({ mode: "open" });
    const cleanupTooltips = setupGlobalTooltips(shadow);
    const click = (event: Event) => {
      const control = (event.target as Element).closest<HTMLButtonElement>("button[data-titlebar-action]");
      if (event.isTrusted && control && shadow?.contains(control) && !control.disabled) dispatch("action", control.dataset.titlebarAction as TitlebarAction);
    };
    const drag = (event: MouseEvent) => {
      if (shouldStartTitlebarDrag(event, node)) dispatch("drag");
    };
    shadow.addEventListener("click", click);
    node.addEventListener("mousedown", drag);
    return { destroy() { cleanupTooltips(); shadow?.removeEventListener("click", click); node.removeEventListener("mousedown", drag); shadow = undefined; } };
  }
  $: if (shadow && installed !== definition) {
    installed = definition;
    try {
      const { fragment, css } = titlebarMarkup(definition);
      const designButton = fragment.querySelector('[data-titlebar-action="design"]');
      for (const attribute of ["aria-label", "title"]) {
        if (designButton?.getAttribute(attribute) === "AIデザイン") designButton.setAttribute(attribute, "デザインを変更");
      }
      if (designButton) {
        const text = document.createTreeWalker(designButton, NodeFilter.SHOW_TEXT);
        while (text.nextNode()) {
          const node = text.currentNode;
          if (node.textContent?.trim() === "AIデザイン") node.textContent = node.textContent.replace("AIデザイン", "デザイン");
        }
      }
      for (const image of fragment.querySelectorAll<HTMLImageElement>("img[data-titlebar-icon]")) { image.src = Icon; image.alt = ""; }
      const style = document.createElement("style");
      // Ancestor hover selectors can also style the close button.
      const hoverCss = css.replace(/"[^"]*"|'[^']*'|:hover(?![\w-])/gi, (token) =>
        /^:hover$/i.test(token)
          ? token + ":where(:not([data-titlebar-hover-suppressed], [data-titlebar-hover-suppressed] *))"
          : token,
      );
      style.textContent = `:host{display:block;min-height:36px;max-height:120px;overflow:hidden;color:inherit}*{box-sizing:border-box}button{font:inherit;cursor:pointer}button:disabled{opacity:.35;cursor:default}button:focus-visible{outline:2px solid currentColor;outline-offset:-3px}[data-titlebar-action=update]{color:rgb(var(--color-accent-accent));border:1px solid currentColor;border-radius:4px;padding:4px 8px;font-size:11px}` + hoverCss + '[data-titlebar-state][hidden],[data-titlebar-action=update][hidden]{display:none!important}';
      shadow.replaceChildren(style, fragment);
    } catch { dispatch("failure"); }
  }
  $: if (shadow && installed === definition) {
    for (const root of shadow.children) {
      if (root.tagName !== "STYLE") root.toggleAttribute("data-titlebar-hover-suppressed", suppressCloseHover);
    }
    if (suppressCloseHover) {
      const close = shadow.querySelector<HTMLButtonElement>('[data-titlebar-action="close"]');
      if (close) {
        close.blur();
        hideTooltip(close);
      }
    }
  }
  $: if (shadow && installed === definition) {
    const back = shadow.querySelector<HTMLButtonElement>('[data-titlebar-action="back"]');
    const update = shadow.querySelector<HTMLButtonElement>('[data-titlebar-action="update"]');
    if (update) update.hidden = !updateAvailable;
    const forward = shadow.querySelector<HTMLButtonElement>('[data-titlebar-action="forward"]');
    if (back) back.disabled = !canGoBack;
    if (forward) forward.disabled = !canGoForward;
    const maximize = shadow.querySelector('[data-titlebar-action="maximize"]');
    maximize?.setAttribute("aria-pressed", String(isMaximized));
    for (const [control, state, label] of [
      [maximize, isMaximized ? "maximized" : "normal", isMaximized ? "元のサイズに戻す" : "最大化"],
      [shadow.querySelector('[data-titlebar-action="theme"]'), theme, theme === "dark" ? "ライトモードに切り替える" : "ダークモードに切り替える"],
    ] as const) {
      control?.setAttribute("aria-label", label);
      control?.setAttribute("title", label);
      for (const icon of control?.querySelectorAll("[data-titlebar-state]") ?? []) icon.toggleAttribute("hidden", icon.getAttribute("data-titlebar-state") !== state);
    }
  }
</script>

<div class="generated-titlebar" data-theme={theme} data-window-state={isMaximized ? "maximized" : "normal"} data-titlebar-hover-suppressed={suppressCloseHover ? "" : undefined} use:mount />
<style>.generated-titlebar { flex: 1; width: 100%; min-width: 0; contain: layout paint; isolation: isolate; }</style>
