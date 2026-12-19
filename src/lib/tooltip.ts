import tippy, { type Instance, type ReferenceElement } from "tippy.js";

const HOVER_DELAY = 160;
const pendingHover = new WeakMap<ReferenceElement, () => void>();

export function hideTooltip(reference: ReferenceElement): void {
  pendingHover.get(reference)?.();
  const instance = reference._tippy;
  instance?.clearDelayTimeouts();
  instance?.hide();
}

export function migrateTitle(element: HTMLElement): void {
  const title = element.getAttribute("title");
  if (title) {
    element.setAttribute("data-tippy-content", title);
    element.removeAttribute("title");
    const instance = (element as ReferenceElement)._tippy;
    if (instance && instance.props.content !== title) instance.setContent(title);
  }
}

/**
 * アプリ全体で title 属性を Tippy.js のカスタムツールチップに自動移行するグローバル設定を行います。
 * @returns クリーンアップ関数
 */
export function setupGlobalTooltips(root: HTMLElement | ShadowRoot = document.body): () => void {
  const instances = new Set<Instance>();
  let hovered: ReferenceElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelHover = () => {
    clearTimeout(timer);
    if (hovered) pendingHover.delete(hovered);
    hovered = undefined;
  };

  // Svelte can append an entire tree one node at a time in the same update.
  // Scan only the outermost additions, skipping text, leaves and detached rows.
  const observer = new MutationObserver((mutations) => {
    const added = new Set<HTMLElement>();
    let removed = false;
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (mutation.target instanceof HTMLElement) migrateTitle(mutation.target);
      } else {
        if (mutation.removedNodes.length) removed = true;
        for (const node of mutation.addedNodes) {
          if (node instanceof HTMLElement) added.add(node);
        }
      }
    }
    for (const node of added) {
      if (!root.contains(node)) continue;
      let parent = node.parentElement;
      while (parent && parent !== root && !added.has(parent)) parent = parent.parentElement;
      if (parent && added.has(parent)) continue;
      migrateTitle(node);
      if (node.childElementCount) migrateChildren(node);
    }
    if (removed) {
      if (hovered && !root.contains(hovered)) cancelHover();
      for (const instance of instances) {
        if (!root.contains(instance.reference)) instance.destroy();
      }
    }
  });

  function migrateChildren(container: HTMLElement | ShadowRoot) {
    for (const element of container.querySelectorAll("[title]")) {
      if (element instanceof HTMLElement) migrateTitle(element);
    }
  }

  if (root instanceof HTMLElement) migrateTitle(root);
  migrateChildren(root);
  observer.observe(root, {
    attributes: true,
    childList: true,
    subtree: true,
    attributeFilter: ["title"],
  });

  function show(reference: ReferenceElement) {
    if (!root.contains(reference) || reference._tippy) return;
    const instance = tippy(reference, {
      theme: "default",
      arrow: false,
      delay: [HOVER_DELAY, 0],
      duration: [100, 70],
      onShow(value) {
        const content = reference.getAttribute("data-tippy-content");
        if (!content || reference.matches(':is([data-standard-add], [data-discord])[aria-expanded="true"]')) return false;
        if (reference.hasAttribute("data-tippy-truncated")) {
          const label = reference.querySelector<HTMLElement>(".truncate");
          if (!label || label.scrollWidth <= label.clientWidth) return false;
        }
        if (value.props.content !== content) value.setContent(content);
      },
      onDestroy: value => instances.delete(value),
    });
    instances.add(instance);
    instance.show();
  }

  // Delay allocation as well as display while the pointer crosses a long list.
  const trigger = (event: Event) => {
    const reference = event.target instanceof Element
      ? event.target.closest<ReferenceElement>("[data-tippy-content]") : null;
    if (!reference || !root.contains(reference) || reference._tippy) return;
    const triggerName = event.type === "mouseover" ? "mouseenter" : event.type === "focusin" ? "focus" : "click";
    if (!(reference.getAttribute("data-tippy-trigger") || "mouseenter focus").split(/\s+/).includes(triggerName)) return;
    if (event.type === "mouseover" && hovered === reference) return;
    cancelHover();
    if (event.type !== "mouseover") return show(reference);
    hovered = reference;
    pendingHover.set(reference, cancelHover);
    timer = setTimeout(() => {
      cancelHover();
      show(reference);
    }, HOVER_DELAY);
  };
  const leave = (event: Event) => {
    if (!hovered) return;
    const next = (event as MouseEvent).relatedTarget;
    if (!(next instanceof Node) || !hovered.contains(next)) cancelHover();
  };
  const events = ["mouseover", "focusin", "click"];
  for (const type of events) root.addEventListener(type, trigger);
  root.addEventListener("mouseout", leave);

  return () => {
    observer.disconnect();
    cancelHover();
    for (const type of events) root.removeEventListener(type, trigger);
    root.removeEventListener("mouseout", leave);
    for (const instance of instances) instance.destroy();
    instances.clear();
  };
}



