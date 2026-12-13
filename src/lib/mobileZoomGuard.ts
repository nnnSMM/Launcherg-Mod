const isTouchDevice = () =>
  typeof navigator !== "undefined" && navigator.maxTouchPoints > 1;

export const setupMobileZoomGuard = () => {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !isTouchDevice()
  ) {
    return;
  }

  const preventDefault = (event: Event) => {
    // The public website allows browser zoom, including after Back from the demo.
    if (event.target instanceof Element && event.target.closest(".landing")) return;
    event.preventDefault();
  };

  document.addEventListener("gesturestart", preventDefault, { passive: false });
  document.addEventListener("gesturechange", preventDefault, {
    passive: false,
  });
  document.addEventListener("gestureend", preventDefault, { passive: false });
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) {
        preventDefault(event);
      }
    },
    { passive: false },
  );

  let lastTouchEndAt = 0;
  document.addEventListener(
    "touchend",
    (event) => {
      const now = Date.now();
      if (now - lastTouchEndAt <= 300) {
        preventDefault(event);
      }
      lastTouchEndAt = now;
    },
    { passive: false },
  );
};
