import tippy, { delegate, type Instance, type Props, type ReferenceElement } from "tippy.js";

export function hideTooltip(reference: ReferenceElement): void {
  const instance = reference._tippy;
  instance?.clearDelayTimeouts();
  instance?.hide();
}

export function migrateTitle(element: HTMLElement): void {
  const title = element.getAttribute("title");
  if (title) {
    element.setAttribute("data-tippy-content", title);
    element.removeAttribute("title");
    (element as HTMLElement & { _tippy?: Instance })._tippy?.setContent(title);
  }
}

/**
 * アプリ全体で title 属性を Tippy.js のカスタムツールチップに自動移行するグローバル設定を行います。
 * @returns クリーンアップ関数
 */
export function setupGlobalTooltips(root: HTMLElement | ShadowRoot = document.body): () => void {
  const instances = new Set<Instance>();
  // MutationObserverを使って、動的に追加された、または変更されたtitle属性を
  // data-tippy-contentに移し替えて、ブラウザ標準のツールチップ表示を防ぐ
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes" && mutation.attributeName === "title") {
        const target = mutation.target as HTMLElement;
        migrateTitle(target);
      } else if (mutation.type === "childList") {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) {
            if (node.hasAttribute("title")) {
              migrateTitle(node);
            }
            node.querySelectorAll("[title]").forEach((el) => {
              if (el instanceof HTMLElement) {
                migrateTitle(el);
              }
            });
          }
        });
      }
    }
    if (root instanceof ShadowRoot) {
      for (const instance of instances) {
        if (instance.reference instanceof Node && !root.contains(instance.reference)) instance.destroy();
      }
    }
  });

  observer.observe(root, {
    attributes: true,
    childList: true,
    subtree: true,
    attributeFilter: ["title"],
  });

  // 初期化時にすでに存在するtitle属性を移し替える
  if (root instanceof HTMLElement) migrateTitle(root);
  root.querySelectorAll("[title]").forEach((el) => {
    if (el instanceof HTMLElement) {
      migrateTitle(el);
    }
  });

  // delegateの対象を[data-tippy-content]にする
  const options: Partial<Props> = {
    theme: "default",
    arrow: false, // 吹き出しの矢印を非表示にする
    delay: [300, 50],
    content(reference) {
      return reference.getAttribute("data-tippy-content") || "";
    },
    // 動的更新のために、表示される直前にも最新の値を読み込む
    onShow(instance) {
      const content = instance.reference.getAttribute("data-tippy-content");
      if (content) {
        instance.setContent(content);
      }
    },
  };
  if (root instanceof ShadowRoot) {
    const trigger = (event: Event) => {
      const reference = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tippy-content]") : null;
      if (!reference || !root.contains(reference) || (reference as HTMLElement & {_tippy?: Instance})._tippy) return;
      const triggerName = event.type === "mouseover" ? "mouseenter" : event.type === "focusin" ? "focus" : "click";
      if (!(reference.getAttribute("data-tippy-trigger") || "mouseenter focus").split(/\s+/).includes(triggerName)) return;
      const instance = tippy(reference, {...options, showOnCreate:true, onDestroy: value => instances.delete(value)});
      instances.add(instance);
    };
    for (const type of ["mouseover", "focusin", "click"]) root.addEventListener(type, trigger);
    return () => {
      observer.disconnect();
      for (const type of ["mouseover", "focusin", "click"]) root.removeEventListener(type, trigger);
      for (const instance of instances) instance.destroy();
      instances.clear();
    };
  }
  const tp = delegate(root, { ...options, target: "[data-tippy-content]" });

  return () => {
    observer.disconnect();
    tp.destroy();
  };
}



