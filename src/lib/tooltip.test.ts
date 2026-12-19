import { describe, expect, it, vi } from "vitest";
import { hideTooltip, migrateTitle, setupGlobalTooltips } from "./tooltip";
import type { ReferenceElement } from "tippy.js";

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
    it("展開中のサイドバーは閉じる操作を説明し、開いている追加メニューは隠す", () => {
      const root = document.createElement("div");
      root.innerHTML = '<button aria-expanded="true" title="サイドバーを閉じる"></button>' +
        '<button data-standard-add aria-expanded="true" title="ゲーム追加"></button>';
      document.body.append(root);
      const cleanup = setupGlobalTooltips(root);
      try {
        const [sidebar, add] = root.querySelectorAll<ReferenceElement>("button");
        sidebar.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        expect(sidebar._tippy?.state.isVisible).toBe(true);
        add.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        expect(add._tippy?.state.isVisible).toBe(false);
      } finally {
        cleanup();
        root.remove();
      }
    });

    it("通過した行は生成せず、初回のホバーで省略された行だけを測り、削除時に解放する", async () => {
      const root = document.createElement("div");
      document.body.append(root);
      const cleanup = setupGlobalTooltips(root);
      const row = document.createElement("a") as ReferenceElement;
      row.setAttribute("data-tippy-content", "長いタイトル");
      row.setAttribute("data-tippy-truncated", "");
      const label = document.createElement("span");
      label.className = "truncate";
      const measure = vi.fn(() => 200);
      Object.defineProperty(label, "scrollWidth", { get: measure });
      Object.defineProperty(label, "clientWidth", { value: 100 });
      root.append(row);
      row.append(label);
      const hover = () => label.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      try {
        hover();
        label.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        expect(row._tippy).toBeUndefined();
        expect(measure).not.toHaveBeenCalled();
        hover();
        hideTooltip(row);
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(row._tippy).toBeUndefined();
        hover();
        await vi.waitFor(() => expect(row._tippy?.state.isVisible).toBe(true));
        expect(measure).toHaveBeenCalledOnce();
        const instance = row._tippy!;
        root.append(row);
        await Promise.resolve();
        expect(instance.state.isDestroyed).toBe(false);
        row.remove();
        await vi.waitFor(() => expect(instance.state.isDestroyed).toBe(true));
      } finally {
        cleanup();
        root.remove();
      }
    });

    it("親子を同時に追加しても子孫を重複走査せず初期化する", async () => {
      const root = document.createElement("div");
      const cleanup = setupGlobalTooltips(root);
      try {
        const parent = document.createElement("div");
        const nested = document.createElement("div");
        const leaf = document.createElement("button");
        leaf.title = "まとめて追加";
        const scan = vi.spyOn(nested, "querySelectorAll");
        root.append(parent);
        parent.append(nested);
        nested.append(leaf);
        await Promise.resolve();
        expect(leaf.dataset.tippyContent).toBe("まとめて追加");
        expect(scan).not.toHaveBeenCalled();
      } finally { cleanup(); }
    });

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

