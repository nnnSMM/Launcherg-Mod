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
  import { readLocalStorageJson, writeLocalStorageJson } from "@/lib/utils";
  import ImportFolderGroup from "./ImportFolderGroup.svelte";
  import { folderKey, splitFolders, uniqueFolders, type FolderPath } from "./importFolders";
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

  const isDemoBuild = __PUBLIC_DEMO_BUILD__;

  export let isOpen: boolean;

  let pathForm: HTMLFormElement | null = null;
  let useCache = true;

  const storageKey = isDemoBuild ? "launcherg-demo-import-folders-v1" : "auto-import-dir-paths";
  const saved = readLocalStorageJson<FolderPath[] | null>(storageKey, null);
  const initial = splitFolders(
    saved ?? [{ id: 0, path: "" }],
    isDemoBuild ? [] : readLocalStorageJson<string[]>("auto-import-presented-store-paths", []),
  );
  let paths = initial.manual;
  let nextId = paths.length;
  let storeFolders = uniqueFolders(initial.store);
  let menuFolders = uniqueFolders(initial.menu);
  let selectedStore = new Set(storeFolders.keys());
  let selectedMenu = new Set(menuFolders.keys());
  let edited = false;
  $: disabled = isDemoBuild || $autoImportProgress.isRunning;
  $: scanFolders = [...uniqueFolders([
    ...paths.map(entry => entry.path),
    ...Array.from(selectedMenu, key => menuFolders.get(key)!),
    ...Array.from(selectedStore, key => storeFolders.get(key)!),
  ]).values()];

  function savePaths() {
    edited = true;
    const entries = paths.map((entry, id) => ({ ...entry, id }));
    for (const key of selectedMenu) {
      entries.push({ id: entries.length, path: menuFolders.get(key)!, source: "menu" });
    }
    for (const key of selectedStore) {
      entries.push({ id: entries.length, path: storeFolders.get(key)!, source: "store" });
    }
    writeLocalStorageJson(storageKey, entries);
  }

  const updatePath = (index: number, value: string) => {
    if (disabled || !paths[index]) return;
    paths[index] = { id: paths[index].id, path: value, source: "manual" };
    savePaths();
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
    if (disabled) return;
    paths = paths.filter((_, i) => i !== index);
    savePaths();
    void focusPath(index);
  };

  const addEmptyPath = () => {
    if (disabled) return;
    const empty = paths.findIndex(entry => !entry.path.trim());
    if (empty >= 0) {
      void focusPath(empty);
    } else {
      paths = [...paths, { id: nextId++, path: "", source: "manual" }];
      savePaths();
      void focusPath(paths.length - 1);
    }
  };

  const confirm = async () => {
    if (isDemoBuild) {
      showInfoToast("デモで" + scanFolders.length + "件のフォルダーを選択しました。実際のゲーム登録は行いません。");
      isOpen = false;
      return;
    }
    if (get(autoImportProgress).isRunning) {
      showInfoToast("いま別のフォルダ読み取りが進行中です。");
      isOpen = false;
      return;
    }

    const folders = scanFolders;
    if (!folders.length) return;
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

      const res = await commandCreateElementsInPc(folders, useCache);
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
    let mounted = true;
    void commandGetStoreImportDirs().then((found) => {
      if (!mounted) return;
      storeFolders = uniqueFolders([...found, ...initial.store]);
    }).catch((error) => reportError("import.auto.storePaths", error));

    void commandGetDefaultImportDirs().then((found) => {
      if (!mounted) return;
      menuFolders = uniqueFolders([...found, ...initial.menu]);
      // Only a first-time user starts with the Windows shortcuts selected.
      // Never put a removed folder back, or override edits made during discovery.
      if (!saved && !edited) selectedMenu = new Set(menuFolders.keys());
      const legacy = paths.filter(entry => !entry.source && menuFolders.has(folderKey(entry.path)));
      if (legacy.length) {
        selectedMenu = new Set([...selectedMenu, ...legacy.map(entry => folderKey(entry.path))]);
        paths = paths.filter(entry => !legacy.includes(entry));
      }
    }).catch((error) => reportError("import.auto.defaultPaths", error));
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
  title="ゲームを自動で追加"
  confirmText={isDemoBuild ? "選択を確認" : "自動追加を開始"}
  fullmodal
  footerButtonBorderless
  confirmDisabled={!scanFolders.length || $autoImportProgress.isRunning}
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
        <span aria-live="polite">指定済み {scanFolders.length}件</span>
      </div>
      {#if isDemoBuild}
        <p class="demo-note">サンプルのフォルダーで検索や選択を試せます。PCのファイルは読み取りません。</p>
      {/if}
      <form bind:this={pathForm} on:submit|preventDefault={addEmptyPath}>
        {#each paths as path, i (path.id)}
          <div class="flex items-end gap-2" role="group" aria-label={`フォルダーパス${i + 1}`}>
            <div class="flex-1 min-w-0">
              <InputPath
                label=""
                ariaLabel={`フォルダーパス${i + 1}`}
                browseButtonLabel={`フォルダー${i + 1}を選択`}
                placeholder="C:\Program Files (x86)"
                path={path.path}
                directory
                {disabled}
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
              {disabled}
              class="remove-path"
            >
              <LibraryIcon name="close" size={18} />
            </button>
          </div>
        {/each}
        <button
          class="add-path"
          type="submit"
          {disabled}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
          </svg>
          フォルダーを追加
        </button>
      </form>
    </div>

    {#if menuFolders.size || storeFolders.size}
      <div class="candidates">
        {#if menuFolders.size}
          <ImportFolderGroup label="スタートメニュー" folders={menuFolders} selected={selectedMenu} disabled={$autoImportProgress.isRunning}
            on:change={event => { selectedMenu = event.detail; savePaths(); }} />
        {/if}
        {#if storeFolders.size}
          <ImportFolderGroup label="Steam・DMM" folders={storeFolders} selected={selectedStore} disabled={$autoImportProgress.isRunning}
            on:change={event => { selectedStore = event.detail; savePaths(); }} />
        {/if}
      </div>
    {/if}

    <!-- svelte-ignore a11y-label-has-associated-control -->
    <label class="skip-scanned" class:disabled>
      <Checkbox bind:value={useCache} {disabled} />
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
  .candidates { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr); }
  .demo-note { color: rgb(var(--color-text-secondary)); margin-top: 6px; font-size: 13px; }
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
