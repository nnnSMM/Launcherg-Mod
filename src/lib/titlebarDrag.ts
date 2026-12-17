// Inspect the original event path so controls inside a design's Shadow DOM
// remain interactive even though the host sees a retargeted event.
export function shouldStartTitlebarDrag(event: MouseEvent, boundary: HTMLElement): boolean {
  if (!event.isTrusted || event.button !== 0 || event.defaultPrevented) return false;
  const path = event.composedPath();
  const end = path.indexOf(boundary);
  if (end < 0) return false;
  return !path.slice(0, end).some(node => node instanceof Element && node.matches(
    'button,a,input,select,textarea,label,summary,[role="button"],[role="link"],[contenteditable]:not([contenteditable="false"])',
  ));
}
