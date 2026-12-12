<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import Checkbox from "@/components/UI/Checkbox.svelte";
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
  <div class="space-y-8">
    {#if !isDemoBuild && $autoImportProgress.isRunning}
      <div class="rounded-md border border-border-primary bg-bg-primary/70 p-4">
        <div class="text-text-primary text-body font-medium">
          フォルダ読み取りはバックグラウンドで進行中です
        </div>
        <div class="mt-1 text-text-tertiary text-body2">
          この画面を閉じても処理は続きます。
        </div>
        <div class="mt-3 text-text-secondary text-body2">
          {$autoImportProgress.message}
          {#if $autoImportProgress.total > 0}
            : {$autoImportProgress.processed}/{$autoImportProgress.total}
          {/if}
        </div>
      </div>
    {/if}

    <div class="space-y-4">
      <div class="text-text-primary text-h4 font-medium">
        自動追加するフォルダ
      </div>
      <form bind:this={pathForm} class="flex flex-col gap-2" on:submit|preventDefault={addEmptyPath}>
        {#each $paths as path, i (path.id)}
          <div class="flex items-end gap-2" role="group" aria-label={`フォルダーパス${i + 1}`}>
            <div class="flex-1 min-w-0">
              <InputPath
                label=""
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
              class="ml-auto p-2 bg-transparent disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <div class="w-5 h-5 i-iconoir-cancel color-text-tertiary hover:color-text-primary transition-all" />
            </button>
          </div>
        {/each}
        <Button
          appendClass="m-auto"
          leftIcon="i-iconoir-plus"
          text="フォルダーパスを追加"
          type="submit"
          disabled={isDemoBuild || $autoImportProgress.isRunning}
          borderless
        />
      </form>
    </div>

    <div class="space-y-2">
      <div class="text-text-primary text-h4 font-medium">オプション</div>
      <!-- svelte-ignore a11y-label-has-associated-control -->
      <label
        class="flex gap-2 {(isDemoBuild || $autoImportProgress.isRunning)
          ? 'cursor-not-allowed opacity-50'
          : 'cursor-pointer'}"
      >
        <Checkbox bind:value={useCache} disabled={isDemoBuild || $autoImportProgress.isRunning} />
        <div>
          <div class="text-text-primary text-body font-medium">
            以前にスキャン対象だったファイルのみを対象にする
          </div>
          <div class="text-text-tertiary text-body2">
            自動追加を一度実行した環境ではこのオプションで対象を減らせます。オフの場合、指定したフォルダを最初から再走査します。
          </div>
        </div>
      </label>
    </div>
  </div>
</Modal>
