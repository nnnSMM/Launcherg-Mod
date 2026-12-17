import { describe, expect, it, vi } from "vitest";
import { migrateTitle, setupGlobalTooltips } from "./tooltip";

describe("tooltip utility", () => {
  describe("migrateTitle", () => {
    it("should migrate title attribute to data-tippy-content and remove title", () => {
      const element = document.createElement("div");
      element.setAttribute("title", "テスト用ツールチップ");

      migrateTitle(element);

      expect(element.getAttribute("title")).toBeNull();
      expect(element.getAttribute("data-tippy-content")).toBe("テスト用ツールチップ");
    });

    it("should do nothing if element has no title attribute", () => {
      const element = document.createElement("div");

      migrateTitle(element);

      expect(element.getAttribute("title")).toBeNull();
      expect(element.getAttribute("data-tippy-content")).toBeNull();
    });
  });

  describe("setupGlobalTooltips", () => {
    it("Shadow DOM内のホバー説明を表示し、更新と破棄に追従する", async () => {
      const host = document.createElement('div'); document.body.append(host);
      const shadow = host.attachShadow({mode:'open'});
      const cell = document.createElement('button'); cell.title = '最初の記録'; shadow.append(cell);
      const cleanup = setupGlobalTooltips(shadow);
      try {
        cell.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,composed:true}));
        await vi.waitFor(() => expect(document.querySelector('.tippy-content')?.textContent).toBe('最初の記録'));
        cell.dispatchEvent(new MouseEvent('mouseleave'));
        cell.title = '更新後の記録';
        await vi.waitFor(() => expect(cell.getAttribute('data-tippy-content')).toBe('更新後の記録'));
        cell.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,composed:true}));
        await vi.waitFor(() => expect(document.querySelector('.tippy-content')?.textContent).toBe('更新後の記録'));
        cell.remove();
        await vi.waitFor(() => expect(document.querySelector('[data-tippy-root]')).toBeNull());
        const next = document.createElement('button'); next.title = 'フォーカスの説明'; shadow.append(next);
        await vi.waitFor(() => expect(next.getAttribute('data-tippy-content')).toBe('フォーカスの説明'));
        next.dispatchEvent(new FocusEvent('focusin',{bubbles:true,composed:true}));
        await vi.waitFor(() => expect(document.querySelector('.tippy-content')?.textContent).toBe('フォーカスの説明'));
      } finally { cleanup(); host.remove(); }
      expect(document.querySelector('[data-tippy-root]')).toBeNull();
    });
    it("should migrate existing title attributes on setup", () => {
      const container = document.createElement("div");
      const child = document.createElement("span");
      child.setAttribute("title", "既存のツールチップ");
      container.appendChild(child);
      document.body.appendChild(container);

      const cleanup = setupGlobalTooltips();

      try {
        expect(child.getAttribute("title")).toBeNull();
        expect(child.getAttribute("data-tippy-content")).toBe("既存のツールチップ");
      } finally {
        cleanup();
        document.body.removeChild(container);
      }
    });

    it("should migrate dynamically added title attributes", async () => {
      const container = document.createElement("div");
      document.body.appendChild(container);

      const cleanup = setupGlobalTooltips();

      try {
        const child = document.createElement("span");
        child.setAttribute("title", "動的追加のツールチップ");
        container.appendChild(child);

        await vi.waitFor(() => {
          expect(child.getAttribute("title")).toBeNull();
          expect(child.getAttribute("data-tippy-content")).toBe("動的追加のツールチップ");
        });
      } finally {
        cleanup();
        document.body.removeChild(container);
      }
    });

    it("should migrate updated title attributes", async () => {
      const container = document.createElement("div");
      const child = document.createElement("span");
      container.appendChild(child);
      document.body.appendChild(container);

      const cleanup = setupGlobalTooltips();

      try {
        child.setAttribute("title", "更新されたツールチップ");

        await vi.waitFor(() => {
          expect(child.getAttribute("title")).toBeNull();
          expect(child.getAttribute("data-tippy-content")).toBe("更新されたツールチップ");
        });
      } finally {
        cleanup();
        document.body.removeChild(container);
      }
    });
  });
});

