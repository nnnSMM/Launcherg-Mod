<script lang="ts">
  import { registerCollectionElementDetails } from "@/lib/registerCollectionElementDetails";
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { loadComponentWithDeadline } from "@/lib/componentLoader";
  import LoadFailure from "@/components/UI/LoadFailure.svelte";
  import { commandUpsertCollectionElement } from "@/lib/command";
  import { showErrorToast, showInfoToast } from "@/lib/toast";
  import { showGameRegistrationToast } from "@/lib/gameRegistrationToast";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import type { AllGameCacheOne } from "@/lib/types";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  const isDemoBuild = import.meta.env.BASE_URL === "./";
  const demoRegistrationDisabledMessage =
    "demo \u3067\u306f\u30b2\u30fc\u30e0\u767b\u9332\u306f\u3067\u304d\u307e\u305b\u3093\u3002\u30db\u30fc\u30e0\u306e\u300c\u30d5\u30a9\u30eb\u30c0\u7d10\u3065\u3051\u3092\u8a66\u3059\u300d\u3067\u5224\u5b9a\u3060\u3051\u78ba\u8a8d\u3067\u304d\u307e\u3059\u3002";

  const handleDropFiles = (files: string[]) => {
    importFileDropPaths = [];
    console.log("[drag-drop] payload:", files);
    for (const file of files) {
      if (!/\.(exe|lnk|url)$/i.test(file)) {
        showErrorToast(
          "ゲームの起動ファイル（.exe / .lnk / .url）をドラッグアンドドロップしてください。フォルダは「ゲーム追加」から「フォルダから自動追加」を選んでください。"
        );
        continue;
      }
      importFileDropPaths.push(file);
    }
    if (importFileDropPaths.length !== 0) {
      importFileDropPathIndex = 0;
      isOpenImportFileDrop = true;
    }
  };

  onMount(() => {
    const disposeFileDrop = manageAsyncCleanup(
      listen<string[]>("tauri://file-drop", (event) => {
        console.log("[tauri://file-drop] received:", event.payload);
        handleDropFiles(event.payload);
      }),
      (error) => reportError("import.drop.file.listen", error),
    );

    const disposeDragDrop = manageAsyncCleanup(
      listen<any>("tauri://drag-drop", (event) => {
        console.log("[tauri://drag-drop] received:", event.payload);
        // Tauri v2 ではペイロードの型が変わっている可能性があるため、配列に変換
        const files = Array.isArray(event.payload)
          ? event.payload
          : event.payload?.paths || event.payload?.files || [];
        if (files.length > 0) {
          handleDropFiles(files);
        }
      }),
      (error) => reportError("import.drop.drag.listen", error),
    );

    return () => {
      disposeFileDrop();
      disposeDragDrop();
    };
  });

  let isOpenImportFileDrop = false;
  const loadManualImport = () => loadComponentWithDeadline(
    () => import("@/components/Sidebar/ImportManually.svelte"), "component.manualImport");
  let importFileDropPathIndex = -1;
  let importFileDropPaths: string[] = [];

  const next = () => {
    if (importFileDropPathIndex < importFileDropPaths.length - 1) {
      isOpenImportFileDrop = true;
      importFileDropPathIndex += 1;
    } else {
      importFileDropPathIndex = -1;
    }
  };
  const importManually = async (arg: {
    exePath: string | null;
    lnkPath: string | null;
    gameCache: AllGameCacheOne;
  }) => {
    if (isDemoBuild) {
      showInfoToast(demoRegistrationDisabledMessage);
      isOpenImportFileDrop = false;
      setTimeout(next, 0);
      return;
    }
    try {
      await commandUpsertCollectionElement(arg);
    } catch (error) {
      reportError("import.drop.upsert", error);
      showErrorToast(getFriendlyErrorMessage(error, "ゲームの登録に失敗しました"));
      return;
    }
    await registerCollectionElementDetails();
    await sidebarCollectionElements.refetch();
    showGameRegistrationToast(arg.gameCache);
    isOpenImportFileDrop = false;
    setTimeout(next, 0);
  };
  const skipImport = () => {
    isOpenImportFileDrop = false;
    setTimeout(next, 0);
  };
</script>

{#if isOpenImportFileDrop && importFileDropPathIndex !== -1 && importFileDropPaths.length}
  {#await loadManualImport() then { default: ImportManually }}
    <ImportManually
      bind:isOpen={isOpenImportFileDrop}
      path={importFileDropPaths[importFileDropPathIndex]}
      cancelText="スキップ"
      on:confirm={(e) => importManually(e.detail)}
      on:cancel={skipImport}
    />
  {:catch error}
    <LoadFailure {error} scope="component.manualImport" />
  {/await}
{/if}
