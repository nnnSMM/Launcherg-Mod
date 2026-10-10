// Native popups may leave the Shadow DOM for viewport positioning/focus.
// Carry presentation variables only; never expose input, HTML or events.
export const NATIVE_PRESENTATION_CONTEXT = Symbol("native-presentation");
export function nativePresentation(source?: HTMLElement) {
  return (node: HTMLElement) => {
    const root = (source ?? node).getRootNode();
    if (!(root instanceof ShadowRoot)) return;
    const origin = source ?? root.host as HTMLElement;
    const copy = () => {
      const style = getComputedStyle(origin);
      for (const property of Array.from(style)) if (/^--(?:color-|session-|index-|atelier-)/.test(property)) node.style.setProperty(property, style.getPropertyValue(property));
    };
    copy();
    const observer = new MutationObserver(copy);
    observer.observe(root.host, {attributes:true, attributeFilter:["data-theme","style"]});
    for (const style of root.querySelectorAll("style")) observer.observe(style, {childList:true, characterData:true, subtree:true});
    return {update:copy, destroy:() => observer.disconnect()};
  };
}
