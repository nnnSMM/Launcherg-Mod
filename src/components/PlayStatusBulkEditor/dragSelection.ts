type Paint = (games: { id: number }[], select: boolean) => void;

export function dragSelection(node: HTMLElement, paint: Paint) {
  const root = node.getRootNode() as Document | ShadowRoot;
  let press: {
    pointer: number;
    x: number;
    y: number;
    first: number;
    select: boolean;
    visited: Set<number>;
  } | null = null;

  function gameAt(target: EventTarget | null) {
    const button = target instanceof Element && target.closest<HTMLButtonElement>("button[data-game-id]:enabled");
    return button && node.contains(button) ? button : null;
  }

  function down(event: PointerEvent) {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const game = gameAt(event.target);
    if (!game) return;
    press = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY,
      first: Number(game.dataset.gameId), select: game.getAttribute("aria-pressed") !== "true",
      visited: new Set(),
    };
  }

  function move(event: PointerEvent) {
    if (!press || event.pointerId !== press.pointer) return;
    if (!(event.buttons & 1)) return reset();
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    const distance = Math.hypot(dx, dy);
    const games: { id: number }[] = [];
    if (!press.visited.size) {
      if (distance < 5) return;
      // Capture on the container only once dragging starts. A normal click
      // reaches its button, but releasing a drag cannot toggle it a second time.
      node.setPointerCapture(press.pointer);
      press.visited.add(press.first);
      games.push({ id: press.first });
    }
    // A fast mouse can cross several virtual rows between pointer events.
    const steps = Math.ceil(distance / 20);
    for (let i = 1; i <= steps; i++) {
      const game = gameAt(root.elementFromPoint(press.x + dx * i / steps, press.y + dy * i / steps));
      if (!game) continue;
      const id = Number(game.dataset.gameId);
      if (!press.visited.has(id)) {
        press.visited.add(id);
        games.push({ id });
      }
    }
    press.x = event.clientX;
    press.y = event.clientY;
    if (games.length) paint(games, press.select);
  }

  function reset() {
    if (press && node.hasPointerCapture(press.pointer)) node.releasePointerCapture(press.pointer);
    press = null;
  }

  function end(event: PointerEvent) {
    if (press?.pointer === event.pointerId) reset();
  }

  const controller = new AbortController();
  const options = { signal: controller.signal };
  node.addEventListener("pointerdown", down, options);
  node.addEventListener("pointermove", move, options);
  node.addEventListener("dragstart", event => event.preventDefault(), options);
  node.addEventListener("lostpointercapture", end, options);
  window.addEventListener("pointerup", end, options);
  window.addEventListener("pointercancel", end, options);
  window.addEventListener("blur", reset, options);
  return { destroy() { controller.abort(); reset(); } };
}
