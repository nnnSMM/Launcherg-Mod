<script lang="ts">
  import Checkbox from "@/components/UI/Checkbox.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import {
    commandCreateElementsInPc,
    commandGetDefaultImportDirs,
    commandGetStoreImportDirs,
  } from "@/lib/command";
  import { showErrorToast, showInfoToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import { createLocalStorageWritable } from "@/lib/utils";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { onMount, tick } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { registerCollectionElementDetails } from "@/lib/registerCollectionElementDetails";
  import InputPath from "@/components/UI/InputPath.svelte";
  import { get } from "svelte/store";
  import {
    autoImportProgress,
    finishAutoImportProgress,
    incrementAutoImportProgress,
    setAutoImportProgressMessage,
    setAutoImportProgressTotal,
    startAutoImportProgress,
  } from "@/store/autoImportProgress";

  const isDemoBuild = import.meta.env.BASE_URL === "./";
  const demoRegistrationDisabledMessage =
    "demo ではゲーム登録はできません。ホームの「フォルダ紐づけを試す」で判定だけ確認できます。";
  const demoLabels = {
    title: "フォルダから自動追加",
  };

  export let isOpen: boolean;

  let pathForm: HTMLFormElement | null = null;
  let useCache = true;

  const [paths, getPaths] = createLocalStorageWritable<{ id: number; path: string }[]>(
    "auto-import-dir-paths",
    isDemoBuild
      ? [{ id: 1, path: "C:\\Program Files (x86)\\demo-games" }]
      : [{ id: Math.floor(Math.random() * 100000), path: "" }],
  );

  const [presentedStorePaths] = createLocalStorageWritable<string[]>(
    "auto-import-presented-store-paths", [],
  );

  const updatePath = (index: number, value: string) => {
    if (isDemoBuild) return;
    paths.update((v) => {
      v[index].path = value;
      return v;
    });
  };

  const focusPath = async (index: number) => {
    await tick();
    if (!isOpen || !pathForm) return;
    const inputs = pathForm.querySelectorAll("input");
    const next = inputs[Math.min(index, inputs.length - 1)] ?? pathForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    next?.focus();
  };

  $: if (isOpen && pathForm && !isDemoBuild) void focusPath(0);

  const removePath = (index: number) => {
    if (isDemoBuild) return;
    paths.update((v) => [...v.slice(0, index), ...v.slice(index + 1)]);
    void focusPath(index);
  };

  const addEmptyPath = () => {
    if (isDemoBuild) return;
    const empty = getPaths().findIndex(entry => !entry.path.trim());
    if (empty >= 0) {
      void focusPath(empty);
    } else {
      paths.update((v) => [...v, { id: Date.now(), path: "" }]);
      void focusPath(getPaths().length - 1);
    }
  };

  const confirm = async () => {
    if (isDemoBuild) {
      showInfoToast(demoRegistrationDisabledMessage);
      isOpen = false;
      return;
    }
    if (get(autoImportProgress).isRunning) {
      showInfoToast("いま別のフォルダ読み取りが進行中です。");
      isOpen = false;
      return;
    }

    startAutoImportProgress();
    setAutoImportProgressMessage("フォルダを読み取り中");
    isOpen = false;
    showInfoToast("フォルダ読み取りを開始しました。ほかの操作を続けられます。");

    let unlistenProgress = () => {};
    let unlistenProgressLive = () => {};

    try {
      unlistenProgress = await listen<{ message?: string }>(
        "progress",
        (event) => {
          const message = event.payload?.message?.trim();
          if (message) {
            setAutoImportProgressMessage(message);
          }
        },
      );
      unlistenProgressLive = await listen<{ max: number | null }>(
        "progresslive",
        (event) => {
          if (typeof event.payload?.max === "number") {
            setAutoImportProgressTotal(event.payload.max);
          } else {
            incrementAutoImportProgress();
          }
        },
      );

      const res = await commandCreateElementsInPc(
        getPaths().map((v) => v.path.trim()).filter(Boolean),
        useCache,
      );
      const hasNewElements = res.length > 0;
      const text = hasNewElements
        ? `${res[0]}${res.length === 1 ? "" : ` など${res.length}件`}追加しました`
        : "新しく追加されたゲームはありません";

      let detailFetchFailed = false;
      try {
        await registerCollectionElementDetails();
      } catch (e) {
        detailFetchFailed = true;
        reportError("import.auto.details", e);
      }

      try {
        await sidebarCollectionElements.refetch();
      } catch (e) {
        reportError("import.auto.refetch", e);
        showInfoToast(text);
        showErrorToast(getFriendlyErrorMessage(e, "追加後のゲーム一覧更新に失敗しました"));
        return;
      }

      showInfoToast(text);
      if (detailFetchFailed && hasNewElements) {
        showErrorToast("ゲームは追加しましたが、詳細情報の取得に失敗しました。時間をおいて再度開くと取得される場合があります。");
      }
    } catch (e) {
      reportError("import.auto", e);
      showErrorToast(getFriendlyErrorMessage(e, "フォルダからの自動追加に失敗しました"));
    } finally {
      try {
        unlistenProgress();
      } catch (error) {
        reportError("import.auto.progress.cleanup", error);
      }
      try {
        unlistenProgressLive();
      } catch (error) {
        reportError("import.auto.progressLive.cleanup", error);
      }
      finishAutoImportProgress();
    }
  };

  onMount(() => {
    if (isDemoBuild) {
      return;
    }
    let mounted = true;
    void commandGetStoreImportDirs().then((storePaths) => {
      if (!mounted) return;
      const presented = new Set(get(presentedStorePaths));
      const normalizePath = (value: string) => value.replace(/^\\\\\?\\/, "").replaceAll("/", "\\").toLowerCase();
      const current = new Set(getPaths().map((entry) => normalizePath(entry.path)));
      const additions = storePaths.flatMap((path) => {
        const key = normalizePath(path);
        if (presented.has(key)) return [];
        presented.add(key);
        return current.has(key) ? [] : [{ id: Math.floor(Math.random() * 100000), path }];
      });
      if (additions.length) paths.update((items) => [...additions, ...items]);
      presentedStorePaths.set([...presented]);
    }).catch((error) => reportError("import.auto.storePaths", error));

    void commandGetDefaultImportDirs()
      .then((defaultPaths) => {
        paths.update((v) => {
          const appendPaths = [];
          for (const defaultPath of defaultPaths) {
            if (!v.some((item) => item.path === defaultPath)) {
              appendPaths.push({
                id: Math.floor(Math.random() * 100000),
                path: defaultPath,
              });
            }
          }
          return [...appendPaths, ...v];
        });
      })
      .catch((error) => {
        reportError("import.auto.defaultPaths", error);
      });
    return () => { mounted = false; };
  });
</script>

<Modal
  {isOpen}
  on:close={() => {
    isOpen = false;
  }}
  on:cancel={() => {
    isOpen = false;
  }}
  title={isDemoBuild ? demoLabels.title : "ゲームを自動で追加"}
  confirmText="自動追加を開始"
  fullmodal
  footerButtonBorderless
  confirmDisabled={!isDemoBuild && (!$paths.some((v) => v.path.trim()) || $autoImportProgress.isRunning)}
  on:confirm={confirm}
>
  <div class="folder-import">
    {#if !isDemoBuild && $autoImportProgress.isRunning}
      <div class="scan-status">
        <div class="section-heading">
          <strong>フォルダーを読み取り中</strong>
          {#if $autoImportProgress.total > 0}
            <span>{$autoImportProgress.processed} / {$autoImportProgress.total}</span>
          {/if}
        </div>
        {#if $autoImportProgress.total > 0}
          <progress aria-label="フォルダーの読み取り" max={$autoImportProgress.total}
            value={$autoImportProgress.processed}></progress>
        {/if}
        <p>{$autoImportProgress.message}</p>
        <p>この画面を閉じても処理は続きます。</p>
      </div>
    {/if}

    <div>
      <div class="section-heading">
        <h4 class="text-h4">自動追加するフォルダー</h4>
        {#if $paths.length > 1}
          <span>指定済み {$paths.filter(item => item.path.trim()).length}件</span>
        {/if}
      </div>
      <form bind:this={pathForm} on:submit|preventDefault={addEmptyPath}>
        {#each $paths as path, i (path.id)}
          <div class="flex items-end gap-2" role="group" aria-label={`フォルダーパス${i + 1}`}>
            <div class="flex-1 min-w-0">
              <InputPath
                label=""
                ariaLabel={`フォルダーパス${i + 1}`}
                browseButtonLabel={`フォルダー${i + 1}を選択`}
                placeholder="C:\Program Files (x86)"
                path={path.path}
                directory
                disabled={isDemoBuild || $autoImportProgress.isRunning}
                withFilter={false}
                browseButtonBorderless
                on:update={(e) => updatePath(i, e.detail.value)}
              />
            </div>
            <button
              on:click={() => removePath(i)}
              type="button"
              aria-label={`フォルダーパス${i + 1}を削除`}
              title={`フォルダーパス${i + 1}を削除`}
              disabled={isDemoBuild || $autoImportProgress.isRunning}
              class="remove-path"
            >
              <LibraryIcon name="close" size={18} />
            </button>
          </div>
        {/each}
        <button
          class="add-path"
          type="submit"
          disabled={isDemoBuild || $autoImportProgress.isRunning}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          フォルダーを追加
        </button>
      </form>
    </div>

    <!-- svelte-ignore a11y-label-has-associated-control -->
    <label class="skip-scanned" class:disabled={isDemoBuild || $autoImportProgress.isRunning}>
      <Checkbox bind:value={useCache} disabled={isDemoBuild || $autoImportProgress.isRunning} />
      <span>
        確認済みのファイルをスキップ
        <small>チェックを外すと、フォルダー内のすべての起動ファイルを再確認します。</small>
      </span>
    </label>
  </div>
</Modal>

<style>
  .folder-import {
    display: flex;
    flex-direction: column;
    gap: 18px;
    color: rgb(var(--color-text-primary));
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .section-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
  .section-heading > span { color: rgb(var(--color-text-tertiary)); font-size: 12px; }
  form { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
  button { display: flex; align-items: center; justify-content: center; border-radius: 7px; background: transparent; }
  button:disabled, .skip-scanned.disabled { opacity: .55; cursor: not-allowed; }
  .remove-path { flex: none; width: 34px; height: 38px; color: rgb(var(--color-text-tertiary)); }
  .remove-path:enabled:hover { color: rgb(var(--color-accent-error)); background: rgba(var(--color-accent-error), .09); }
  .add-path {
    align-self: flex-start;
    min-height: 34px;
    margin-left: -6px;
    gap: 6px;
    padding: 0 8px;
    color: rgb(var(--color-text-link));
    font-size: 13px;
    font-weight: 600;
  }
  .add-path:enabled:hover { background: rgba(var(--color-text-link), .1); }
  .skip-scanned {
    display: flex;
    align-items: baseline;
    gap: 10px;
    border-top: 1px solid var(--color-border-primary);
    padding-top: 18px;
    font-weight: 600;
    cursor: pointer;
  }
  .skip-scanned :global(input) { flex: none; align-self: flex-start; margin-top: 3px; }
  .skip-scanned small, .scan-status p { display: block; color: rgb(var(--color-text-tertiary)); margin-top: 3px; font-size: 13px; font-weight: 400; }
  .scan-status { background: rgb(var(--color-bg-primary)); border-radius: 8px; padding: 12px 14px; overflow-wrap: anywhere; }
  .scan-status progress { display: block; width: 100%; height: 6px; margin-block: 8px; accent-color: rgb(var(--color-accent-accent)); }
  @media (max-height: 550px) {
    .folder-import { gap: 10px; }
    .skip-scanned { padding-top: 12px; }
  }
</style>
