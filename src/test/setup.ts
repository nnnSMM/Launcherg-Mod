import { afterEach, vi } from "vitest";

afterEach(() => {
  if (vi.isFakeTimers()) {
    vi.clearAllTimers();
    vi.useRealTimers();
  }

  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
});
