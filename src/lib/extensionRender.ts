// Generated views replace their markup; retain the user's active control and
// unfinished input when a background refresh renders the same field again.
export function replaceExtensionView(shadow: ShadowRoot, style: HTMLStyleElement, fragment: DocumentFragment) {
  const active = shadow.activeElement as HTMLElement | null;
  const controls = (root: ShadowRoot | DocumentFragment) => [...root.querySelectorAll<HTMLElement>("[data-event],input,select,textarea,button,[tabindex]")];
  const matches = (element: HTMLElement) => active && element.tagName === active.tagName && element.id === active.id && element.dataset.event === active.dataset.event && element.dataset.id === active.dataset.id;
  const index = active ? controls(shadow).filter(matches).indexOf(active) : -1;
  const next = index >= 0 ? controls(fragment).filter(matches)[index] : undefined;
  let selection: [number | null, number | null, "forward" | "backward" | "none" | null] | undefined;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) selection = [active.selectionStart, active.selectionEnd, active.selectionDirection];
  if (active instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (active.value !== active.defaultValue || active.getAttribute("value") === next.getAttribute("value")) next.value = active.value;
    if (active.hasAttribute("checked") === next.hasAttribute("checked")) next.checked = active.checked;
  } else if (active instanceof HTMLTextAreaElement && next instanceof HTMLTextAreaElement && (active.value !== active.defaultValue || active.textContent === next.textContent)) next.value = active.value;
  else if (active instanceof HTMLSelectElement && next instanceof HTMLSelectElement && active.innerHTML === next.innerHTML) next.value = active.value;
  shadow.replaceChildren(style, fragment);
  if (next && !next.matches(":disabled")) {
    next.focus({ preventScroll: true });
    if (selection?.[0] !== null && selection?.[0] !== undefined && (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement)) {
      try { next.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined); } catch { /* Number/date inputs have no text selection. */ }
    }
  }
}
