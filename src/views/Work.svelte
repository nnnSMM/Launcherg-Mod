<script lang="ts">
  import { onMount } from "svelte";
  import { works } from "@/store/works";
  import Work from "@/components/Work/Work.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import { commandGetCollectionElement } from "@/lib/command";
  import type { CollectionElement, Work as WorkType } from "@/lib/types";
  import { listen } from "@tauri-apps/api/event";
  import { manageAsyncCleanup } from "@/lib/asyncCleanup";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  export let params: { id: string };

  let currentWork: WorkType | null = null;
  let currentElement: CollectionElement | null = null;
  let errorMsg: string | null = null;
  let loadRequestId = 0;
  let elementRefreshRequestId = 0;

  const loadData = async (id: number) => {
    const requestId = ++loadRequestId;
    elementRefreshRequestId += 1;
    errorMsg = null;
    try {
      const w = await works.get(id);
      if (requestId !== loadRequestId) return;
      if (!w) throw new Error("Work not found");
      const e = await commandGetCollectionElement(w.id);
      if (requestId !== loadRequestId) return;
      currentWork = w;
      currentElement = e;
    } catch (error) {
      if (requestId !== loadRequestId) return;
      reportError("work.load", error);
      errorMsg = getFriendlyErrorMessage(
        error,
        "ゲーム情報の読み込みに失敗しました",
      );
    }
  };

  $: if (params.id) {
    currentWork = null;
    currentElement = null;
    void loadData(+params.id);
  }

  onMount(() => {
    const refetchSidebar = () =>
      sidebarCollectionElements.refetch().catch((error) => {
        reportError("work.sidebar.refetch", error);
      });

    void refetchSidebar();

    const disposeCollectionListener = manageAsyncCleanup(
      listen<number>("collection-element-updated", (event) => {
        if (event.payload === +params.id) {
          // UIの再構築を防ぐため、プロパティの静かな更新のみ行う
          if (currentWork) {
            const workId = currentWork.id;
            const refreshRequestId = ++elementRefreshRequestId;
            void commandGetCollectionElement(workId)
              .then((element) => {
                if (
                  refreshRequestId === elementRefreshRequestId &&
                  currentWork?.id === workId &&
                  +params.id === workId
                ) {
                  currentElement = element;
                }
              })
              .catch((error) => {
                if (
                  refreshRequestId === elementRefreshRequestId &&
                  currentWork?.id === workId &&
                  +params.id === workId
                ) {
                  reportError("work.collection.refresh", error);
                }
              });
          }
        }
        // サイドバーのプレイ時間等も最新化
        void refetchSidebar();
      }),
      (error) => reportError("work.collection.listen", error),
    );

    return () => {
      loadRequestId += 1;
      elementRefreshRequestId += 1;
      disposeCollectionListener();
    };
  });
</script>

{#if errorMsg}
  <div class="p-4 text-text-error">
    Error loading game data: {errorMsg}
  </div>
{:else if currentWork && currentElement}
  <div class="w-full h-full">
    <Work work={currentWork} element={currentElement} />
  </div>
{/if}
