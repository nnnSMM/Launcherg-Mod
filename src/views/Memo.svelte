<script lang="ts">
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
  import { onDestroy, onMount } from "svelte";
  import { backgroundState } from "@/store/background";
  import { handleMarkdownClick } from "@/lib/utils";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { location } from "svelte-spa-router";
  import { get } from "svelte/store";
  import { shouldCleanupBgImage } from "@/lib/routeHelper";

  export let params: { id: string };
  $: id = +params.id;

  let height: number;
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

  onMount(() => {
    // Background is now handled by reactive registration
  });

  const localizeEditorToolbar = (editor: EasyMDE) => {
    const toolbarElements = (
      editor as EasyMDE & { toolbarElements?: Record<string, HTMLElement> }
    ).toolbarElements;
    if (!toolbarElements) return;

    const labels: Record<string, string> = {
      bold: "太字",
      italic: "斜体",
      heading: "見出し",
      quote: "引用",
      "unordered-list": "箇条書き",
      "ordered-list": "番号付きリスト",
      link: "リンクを挿入",
      image: "画像を挿入",
      screenshot: "スクリーンショットを挿入",
      preview: "プレビュー切替",
      "side-by-side": "左右表示",
    };

    Object.entries(labels).forEach(([name, label]) => {
      const button = toolbarElements[name];
      if (!button) return;
      button.title = label;
      button.setAttribute("aria-label", label);
    });
  };

  const mde = (node: HTMLElement) => {
    const editorId = id;
    let isDestroyed = false;
    const isActive = () =>
      !isDestroyed && id === editorId && +params.id === editorId;
    const easyMDE = new EasyMDE({
      element: node,
      spellChecker: false,
      sideBySideFullscreen: false,
      previewImagesInEditor: true,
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
        "|",
        "preview",
        "side-by-side",
      ],
      imagesPreviewHandler: (imagePath) => convertFileSrc(imagePath),
    });
    localizeEditorToolbar(easyMDE);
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
<div data-design-memo class="w-full h-full min-w-0 bg-transparent flex flex-col" bind:clientHeight={height} on:click={handleMarkdownClick}>
  <header class="memo-heading">
    <h1>メモ</h1>
    <span>{currentElement?.gamename ?? ""}</span>
  </header>
  {#key id}
    <textarea id="mde" use:mde />
  {/key}
</div>

<style>
  .memo-heading { display: flex; gap: 16px; align-items: baseline; padding: 20px 24px 14px; background: rgb(var(--color-bg-primary)); }
  .memo-heading h1 { flex: none; font-size: 22px; font-weight: 700; color: rgb(var(--color-text-primary)); }
  .memo-heading span { font-size: 14px; color: rgb(var(--color-text-tertiary)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
