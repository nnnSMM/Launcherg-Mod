<script lang="ts">
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import "easymde/dist/easymde.min.css";
  import EasyMDE from "easymde";
  import { readImage } from "@tauri-apps/plugin-clipboard-manager";
  import {
    commandSaveScreenshotByPid,
    commandUploadImage,
  } from "@/lib/command";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import { open } from "@tauri-apps/plugin-dialog";
  import { memo } from "@/store/memoState";
  import { startProcessMap } from "@/store/startProcessMap";
  import { showErrorToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { onDestroy } from "svelte";
  import { parseMarkdown } from "@/lib/markdown";
  import { backgroundState } from "@/store/background";
  import { handleMarkdownClick } from "@/lib/utils";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { location } from "svelte-spa-router";
  import { get } from "svelte/store";
  import { shouldCleanupBgImage } from "@/lib/routeHelper";

  export let params: { id: string };
  $: id = +params.id;

  const modes = [
    { key: "edit", label: "編集", icon: "i-material-symbols-edit-outline-rounded" },
    { key: "split", label: "分割", icon: "i-material-symbols-vertical-split-outline-rounded" },
    { key: "preview", label: "プレビュー", icon: "i-material-symbols-visibility-outline-rounded" },
  ] as const;
  type MemoMode = typeof modes[number]["key"];
  let mode: MemoMode = "edit";
  let width = 0;
  let editor: EasyMDE | null = null;

  function changeMode(next: MemoMode) {
    if (!editor || next === mode) return;
    if (next === "preview" || (next === "edit" && mode === "preview")) {
      EasyMDE.togglePreview(editor);
    } else {
      EasyMDE.toggleSideBySide(editor);
    }
  }
  let registeredBgImage: string | null = null;
  let skyWayImportPromise: Promise<typeof import("@/store/skyway")> | null =
    null;

  const syncSkyWayMemo = async (
    workId: number,
    text: string,
    isActive: () => boolean,
  ) => {
    skyWayImportPromise ??= import("@/store/skyway");
    const { skyWay } = await skyWayImportPromise;
    if (!isActive()) return;
    await skyWay.syncMemo(workId, text);
  };

  $: currentElement = $sidebarCollectionElements.find((e) => e.id === id);

  $: bgImage = currentElement
    ? currentElement.thumbnail && currentElement.thumbnail.trim() !== ""
      ? `${convertFileSrc(currentElement.thumbnail)}?v=${currentElement.updatedAt}`
      : "/images/dummy_thumbnail.svg"
    : null;

  $: if (bgImage) {
    backgroundState.set({
      imageUrl: bgImage,
      opacity: 1,
    });
    registeredBgImage = bgImage;
  }

  onDestroy(() => {
    backgroundState.update((state) => {
      const nextPath = get(location);
      if (shouldCleanupBgImage(nextPath)) {
        if (registeredBgImage && state.imageUrl === registeredBgImage) {
          return {
            imageUrl: null,
            opacity: 0,
          };
        }
      }
      return state;
    });
  });

  const setupToolbar = (editor: EasyMDE) => {
    const toolbarElements = (
      editor as EasyMDE & { toolbarElements?: Record<string, HTMLElement> }
    ).toolbarElements;
    if (!toolbarElements) return;

    const tools: Record<string, [string, string]> = {
      undo: ["元に戻す", "i-material-symbols-undo-rounded"],
      redo: ["やり直す", "i-material-symbols-redo-rounded"],
      bold: ["太字", "i-material-symbols-format-bold-rounded"],
      italic: ["斜体", "i-material-symbols-format-italic-rounded"],
      heading: ["見出し", "i-material-symbols-format-h1-rounded"],
      quote: ["引用", "i-material-symbols-format-quote-rounded"],
      "unordered-list": ["箇条書き", "i-material-symbols-format-list-bulleted-rounded"],
      "ordered-list": ["番号付きリスト", "i-material-symbols-format-list-numbered-rounded"],
      link: ["リンクを挿入", "i-material-symbols-link-rounded"],
      image: ["画像を挿入", "i-material-symbols-image-outline-rounded"],
      screenshot: ["スクリーンショットを挿入", "i-material-symbols-screenshot-monitor-outline-rounded"],
    };
    const toolbar = toolbarElements.bold.parentElement!;
    toolbar.setAttribute("aria-label", "メモの書式と挿入");
    Object.entries(tools).forEach(([name, [label, icon]]) => {
      const button = toolbarElements[name];
      if (!button) return;
      const glyph = document.createElement("span");
      glyph.className = icon;
      glyph.setAttribute("aria-hidden", "true");
      button.replaceChildren(glyph);
      button.title = label + (button.title.match(/\s*\([^()]+\)$/)?.[0] ?? "");
      button.setAttribute("aria-label", label);
    });
    // EasyMDE の Ctrl+P / F9 でもヘッダーの選択状態を同期する。
    toolbarElements.preview.hidden = true;
    if (toolbarElements["side-by-side"]) toolbarElements["side-by-side"].hidden = true;
    const wrapper = editor.codemirror.getWrapperElement();
    const observer = new MutationObserver(() => {
      const preview = toolbar.classList.contains("disabled-for-preview");
      mode = preview ? "preview" : wrapper.classList.contains("CodeMirror-sided") ? "split" : "edit";
      if (preview !== editor.codemirror.getOption("readOnly")) {
        editor.codemirror.setOption("readOnly", preview);
      }
    });
    const options = { attributeFilter: ["class"] };
    observer.observe(toolbar, options);
    observer.observe(wrapper, options);

    const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button:not([hidden])"));
    buttons[0].tabIndex = 0;
    const move = (event: KeyboardEvent) => {
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      if (index === -1) return;
      const dest = {
        ArrowLeft: (index + buttons.length - 1) % buttons.length,
        ArrowRight: (index + 1) % buttons.length,
        Home: 0,
        End: buttons.length - 1,
      }[event.key];
      if (dest === undefined) return;
      event.preventDefault();
      buttons.forEach((button, i) => button.tabIndex = i === dest ? 0 : -1);
      buttons[dest].focus();
    };
    toolbar.addEventListener("keydown", move);
    return () => {
      observer.disconnect();
      toolbar.removeEventListener("keydown", move);
    };
  };

  const mde = (node: HTMLElement) => {
    const editorId = id;
    let isDestroyed = false;
    const isActive = () =>
      !isDestroyed && id === editorId && +params.id === editorId;
    let lastPreview: { target: HTMLElement; text: string } | undefined;
    const easyMDE = new EasyMDE({
      element: node,
      autoDownloadFontAwesome: false,
      minHeight: "0px",
      spellChecker: false,
      sideBySideFullscreen: false,
      previewImagesInEditor: true,
      previewRender: (text, target) => {
        // CodeMirror はカーソル移動でも更新を通知する。本文が同じ間は表示位置と文字選択を保つ。
        if (lastPreview?.target === target && lastPreview.text === text) return null;
        const html = parseMarkdown(text);
        lastPreview = { target, text };
        return html;
      },
      autofocus: false,
      placeholder: "セーブ位置や次の目標などをメモ…",
      status: ["autosave", "lines", "cursor"],
      autosave: {
        enabled: true,
        delay: 1000,
        text: "自動保存　",
        timeFormat: { locale: "ja-JP", format: { hour: "2-digit", minute: "2-digit", second: "2-digit" } },
        uniqueId: `memo-${editorId}`,
      },
      toolbar: [
        "undo",
        "redo",
        "|",
        "bold",
        "italic",
        "heading",
        "|",
        "quote",
        "unordered-list",
        "ordered-list",
        "|",
        "link",
        {
          name: "image",
          action: async () => {
            if (!isActive()) return;
            const selected = await open({
              multiple: false,
              filters: [
                {
                  name: "画像",
                  extensions: ["png", "jpeg", "jpg", "*"],
                },
              ],
            });
            if (!isActive() || selected === null || Array.isArray(selected)) {
              return;
            }
            insertImage(selected.path);
          },
          className: "fa fa-picture-o",
          title: "画像を挿入",
        },
        {
          name: "screenshot",
          action: async () => {
            if (!isActive()) return;
            const startProcessId = $startProcessMap[editorId];
            try {
              const screenshotPath = await commandSaveScreenshotByPid(
                editorId,
                startProcessId,
              );
              if (!isActive()) return;
              insertImage(screenshotPath);
            } catch (e) {
              if (!isActive()) return;
              reportError("memo.screenshot.capture", e);
              showErrorToast(getFriendlyErrorMessage(e, "スクリーンショットの取得に失敗しました"));
            }
          },
          className: "fa fa-desktop",
          title: "スクリーンショットを挿入",
        },
        "preview",
        "side-by-side",
      ],
      imagesPreviewHandler: (imagePath) => convertFileSrc(imagePath),
    });
    editor = easyMDE;
    mode = "edit";
    const cleanupToolbar = setupToolbar(easyMDE);
    easyMDE.codemirror.getInputField().setAttribute("aria-label", "メモの本文");
    const onPaste = async () => {
      try {
        if (!isActive()) return;
        const image = await readImage();
        if (!isActive()) return;
        const rgba = await image.rgba();
        if (!isActive()) return;
        const size = await image.size();
        if (!isActive()) return;

        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          return;
        }
        const imageData = new ImageData(
          new Uint8ClampedArray(rgba),
          size.width,
          size.height,
        );
        ctx.putImageData(imageData, 0, 0);
        const base64Image = canvas.toDataURL("image/png").split(",")[1];

        const imagePath = await commandUploadImage(editorId, base64Image);
        if (!isActive()) return;
        insertImage(imagePath);
      } catch {}
    };
    const insertImage = (imagePath: string) => {
      if (!isActive()) return;
      const cursor = easyMDE.codemirror.getCursor();
      const prev = easyMDE.value();
      const lines = prev.split("\n");
      const newLines: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        newLines.push(lines[i]);
        if (i === cursor.line) {
          newLines.push(`![](${imagePath})`);
          newLines.push("");
        }
      }
      easyMDE.codemirror.setValue(newLines.join("\n"));
      easyMDE.codemirror.setCursor({ line: cursor.line + 2, ch: 0 });
    };
    const ele = node.closest(".EasyMDEContainer") || node.parentElement;

    ele?.addEventListener("paste", onPaste);

    const syncTimer = setInterval(() => {
      if (!isActive()) return;
      const current = easyMDE.value();
      if ($memo.find((v) => v.workId === editorId)?.value !== current) {
        memo.update((memos) =>
          memos.reduce(
            (acc, cur) => {
              if (cur.workId !== editorId) acc.push(cur);
              return acc;
            },
            [
              { workId: editorId, value: current, lastModified: "local" },
            ] as typeof $memo,
          ),
        );
        void syncSkyWayMemo(editorId, current, isActive).catch((error) => {
          console.error("Failed to sync memo with SkyWay", error);
        });
      }
    }, 1000);

    const unsubscribe = memo.subscribe((memos) => {
      if (!isActive()) return;
      const memo = memos.find((v) => v.workId === editorId);
      if (memo?.lastModified === "remote" && easyMDE.value() !== memo.value) {
        easyMDE.value(memo.value);
      }
    });
    return {
      destroy: () => {
        isDestroyed = true;
        cleanupToolbar?.();
        if (editor === easyMDE) editor = null;
        ele?.removeEventListener("paste", onPaste);
        unsubscribe();
        clearInterval(syncTimer);
        easyMDE.cleanup();
        const wrapper = easyMDE.codemirror.getWrapperElement();
        const container = wrapper.parentElement;
        if (node.isConnected && container?.parentElement) {
          easyMDE.toTextArea();
        }
      },
    };
  };
</script>

<!-- svelte-ignore a11y-click-events-have-key-events -->
<!-- svelte-ignore a11y-no-static-element-interactions -->
<div data-design-memo class="memo-editor w-full h-full min-w-0 bg-transparent flex flex-col"
  bind:clientWidth={width} class:narrow={width < 650} class:small={width < 475}
  on:click={handleMarkdownClick}>
  <header class="memo-heading">
    <h1><LibraryIcon name="note" size={21} />メモ</h1>
    <span class="memo-game" title={currentElement?.gamename}>{currentElement?.gamename ?? ""}</span>
    <div class="memo-modes" role="group" aria-label="メモの表示">
      {#each modes as item}
        <button type="button" aria-label={item.label} title={item.label} aria-pressed={mode === item.key}
          on:click={() => changeMode(item.key)}>
          <span class={item.icon} aria-hidden="true" />
          {#if width >= 650}{item.label}{/if}
        </button>
      {/each}
    </div>
  </header>
  {#key id}
    <div class="memo-page">
      <textarea id="mde" use:mde />
    </div>
  {/key}
</div>

<style>
  .memo-editor { padding: clamp(16px, 2.3vw, 42px); gap: 18px; }
  .memo-heading, .memo-modes, .memo-modes button { display: flex; align-items: center; }
  .memo-heading { gap: 14px; }
  .memo-heading h1 { display: flex; align-items: center; gap: 8px; flex: none; font-size: 20px; font-weight: 650; color: rgb(var(--color-text-primary)); }
  .memo-heading h1 :global(svg) { color: var(--highlight, rgb(var(--color-text-link))); }
  .memo-game {
    padding-left: 14px;
    border-left: 1px solid var(--color-border-primary);
    font-size: 14px;
    color: rgb(var(--color-text-secondary));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .memo-game:empty { display: none; }
  .memo-modes { flex: none; margin-left: auto; gap: 2px; padding: 3px; border-radius: 8px; background: rgb(var(--color-bg-tertiary)); }
  .memo-modes button {
    gap: 6px;
    justify-content: center;
    height: 30px;
    padding: 0 11px;
    font-size: 13px;
    font-weight: 550;
    border-radius: 5px;
    color: rgb(var(--color-text-secondary));
    background: transparent;
  }
  .memo-modes button span { font-size: 17px; }
  .memo-modes button:hover { color: rgb(var(--color-text-primary)); }
  .memo-modes button[aria-pressed=true] {
    background: rgb(var(--color-bg-secondary));
    color: var(--highlight, rgb(var(--color-text-link)));
    box-shadow: 0 1px 3px #0002;
  }
  .memo-page {
    min-height: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--color-border-primary);
    border-radius: 10px;
    background: rgb(var(--color-bg-primary));
  }
  .memo-modes button:focus-visible, .memo-page :global(.editor-toolbar button:focus-visible) {
    outline: 2px solid var(--highlight, rgb(var(--color-text-link)));
  }
  .memo-page:focus-within { border-color: color-mix(in srgb, var(--highlight) 55%, var(--color-border-primary)); }
  .memo-editor .memo-page :global(.EasyMDEContainer) { min-height: 0; flex: 1; }
  .memo-editor .memo-page :global(.editor-toolbar) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 6px 12px;
    border: 0 !important;
    border-bottom: 1px solid var(--color-border-primary) !important;
    border-radius: 0;
  }
  .memo-editor .memo-page :global(.editor-toolbar.disabled-for-preview),
  .memo-editor .memo-page :global(.editor-toolbar button[hidden]) { display: none; }
  .memo-editor .memo-page :global(.editor-toolbar button:not([hidden])) {
    display: grid;
    place-items: center;
    min-width: 34px;
    height: 34px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    color: rgb(var(--color-text-secondary));
  }
  .memo-editor .memo-page :global(.editor-toolbar button span) { font-size: 19px; color: inherit; }
  .memo-editor .memo-page :global(.editor-toolbar button:hover) {
    background: rgb(var(--color-bg-tertiary));
    color: rgb(var(--color-text-primary));
  }
  .memo-editor .memo-page :global(.editor-toolbar button.active) {
    color: var(--highlight, rgb(var(--color-text-link)));
    background: var(--selection, rgba(var(--color-accent-accent), .12));
  }
  .memo-editor .memo-page :global(.editor-toolbar i.separator) {
    height: 18px;
    margin: 0 7px;
    border: 0;
    border-left: 1px solid var(--color-border-primary);
  }
  .memo-editor .memo-page :global(.editor-preview) {
    color: rgb(var(--color-text-primary)) !important;
    padding: 34px max(20px, calc((100% - 820px) / 2)) 64px;
    line-height: 1.85;
    font-size: 15px;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .memo-editor .memo-page :global(.editor-preview > :first-child) { margin-top: 0; }
  .memo-editor .memo-page :global(.editor-preview-side) { padding: 34px 24px; border: 0; }
  .memo-editor .memo-page :global(.CodeMirror) { min-height: 0; border: 0; border-radius: 0; }
  .memo-editor .memo-page :global(.EasyMDEContainer.sided--no-fullscreen) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: auto minmax(0, 1fr) auto;
  }
  .memo-editor .memo-page :global(.editor-statusbar) {
    grid-column: 1 / -1;
    padding: 9px 16px;
    font-size: 12px;
    background: rgb(var(--color-bg-secondary));
  }
  .narrow .memo-modes button { width: 36px; padding: 0; }
  .narrow .memo-page :global(.EasyMDEContainer.sided--no-fullscreen) {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto repeat(2, minmax(0, 1fr)) auto;
  }
  .narrow .memo-page :global(.EasyMDEContainer.sided--no-fullscreen .editor-toolbar),
  .narrow .memo-page :global(.EasyMDEContainer.sided--no-fullscreen .editor-preview-side) { grid-column: 1; }
  .narrow .memo-page :global(.EasyMDEContainer.sided--no-fullscreen .editor-preview-side) { border-top: 1px solid var(--color-border-primary); }
  .narrow .memo-page :global(.EasyMDEContainer.sided--no-fullscreen .CodeMirror-sided) { border-right: 0 !important; }
  .narrow .memo-page :global(.CodeMirror-lines) { padding: 8px 6px 40px; }
  .narrow .memo-page :global(.editor-preview) { padding: 18px; }
  .small.memo-editor { padding: 12px; gap: 12px; }
  .small .memo-heading { gap: 10px; }
  .small .memo-game { padding-left: 10px; font-size: 13px; }
  .small .memo-page :global(.editor-toolbar) { padding: 4px; gap: 0; }
  .small .memo-page :global(.editor-toolbar button:not([hidden])) { min-width: 30px; }
  .small .memo-page :global(.editor-toolbar i.separator),
  .small .memo-page :global(.editor-statusbar .cursor) { display: none; }
</style>
