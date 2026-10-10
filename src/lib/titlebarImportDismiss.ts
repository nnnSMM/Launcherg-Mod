/** Generated controls live in a shadow root; composedPath preserves their identity. */
export function dismissTitlebarImport(panel: HTMLElement, close: () => void) {
  const click = (event: MouseEvent) => {
    if (event.composedPath().some(node => node === panel ||
      (node instanceof HTMLElement && node.dataset.titlebarAction === "add"))) return;
    close();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
  };
  window.addEventListener("click", click, true);
  window.addEventListener("keydown", keydown, true);
  return { destroy() {
    window.removeEventListener("click", click, true);
    window.removeEventListener("keydown", keydown, true);
  } };
}
