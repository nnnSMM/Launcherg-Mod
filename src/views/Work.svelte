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
  let isDestroyed = false;
  type ElementRefreshCycle = {
    isActive: boolean;
    queued?: { workId: number; requestId: number; showLoadError: boolean };
  };
  let elementRefreshCycle: ElementRefreshCycle = { isActive: false };

  const performElementRefresh = async (
    workId: number,
    requestId: number,
    showLoadError: boolean,
  ) => {
    try {
      const element = await commandGetCollectionElement(workId);
      if (
        !isDestroyed &&
        requestId === elementRefreshRequestId &&
        currentWork?.id === workId &&
        +params.id === workId
      ) {
        currentElement = element;
      }
    } catch (error) {
      if (
        !isDestroyed &&
        requestId === elementRefreshRequestId &&
        currentWork?.id === workId &&
        +params.id === workId
      ) {
        if (showLoadError) {
          reportError("work.load", error);
          errorMsg = getFriendlyErrorMessage(
            error,
            "ゲーム情報の読み込みに失敗しました",
          );
        } else {
          reportError("work.collection.refresh", error);
        }
      }
    }
  };

  const queueElementRefresh = (
    workId: number,
    requestId: number,
    showLoadError: boolean,
  ) => {
    if (isDestroyed) return;

    const cycle = elementRefreshCycle;
    cycle.queued = { workId, requestId, showLoadError };
    if (cycle.isActive) return;

    const runElementRefreshCycle = async () => {
      try {
        while (
          !isDestroyed &&
          cycle === elementRefreshCycle &&
          cycle.queued !== undefined
        ) {
          const nextRefresh = cycle.queued;
          cycle.queued = undefined;
          await performElementRefresh(
            nextRefresh.workId,
            nextRefresh.requestId,
            nextRefresh.showLoadError,
          );
        }
      } finally {
        cycle.isActive = false;
      }
    };

    cycle.isActive = true;
    void runElementRefreshCycle();
  };

  const loadData = async (id: number) => {
    const requestId = ++loadRequestId;
    elementRefreshRequestId += 1;
    elementRefreshCycle = { isActive: false };
    errorMsg = null;
    try {
      const w = await works.get(id);
      if (isDestroyed || requestId !== loadRequestId) return;
      if (!w) throw new Error("Work not found");
      const refreshRequestId = elementRefreshRequestId;
      try {
        const e = await commandGetCollectionElement(w.id);
        if (isDestroyed || requestId !== loadRequestId) return;
        currentWork = w;
        if (refreshRequestId === elementRefreshRequestId) {
          currentElement = e;
        } else {
          queueElementRefresh(w.id, elementRefreshRequestId, true);
        }
      } catch (error) {
        if (isDestroyed || requestId !== loadRequestId) return;
        if (refreshRequestId !== elementRefreshRequestId) {
          currentWork = w;
          queueElementRefresh(w.id, elementRefreshRequestId, true);
          return;
        }
        throw error;
      }
    } catch (error) {
      if (isDestroyed || requestId !== loadRequestId) return;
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
    isDestroyed = false;
    const refetchSidebar = () =>
      sidebarCollectionElements.refetch().catch((error) => {
        reportError("work.sidebar.refetch", error);
      });

    void refetchSidebar();

    const disposeCollectionListener = manageAsyncCleanup(
      listen<number>("collection-element-updated", (event) => {
        if (isDestroyed) return;
        if (event.payload === +params.id) {
          const refreshRequestId = ++elementRefreshRequestId;
          // UIの再構築を防ぐため、プロパティの静かな更新のみ行う
          if (currentWork?.id === event.payload) {
            const workId = currentWork.id;
            queueElementRefresh(
              workId,
              refreshRequestId,
              currentElement === null,
            );
          }
        }
        // サイドバーのプレイ時間等も最新化
        void refetchSidebar();
      }),
      (error) => reportError("work.collection.listen", error),
    );

    return () => {
      isDestroyed = true;
      loadRequestId += 1;
      elementRefreshRequestId += 1;
      elementRefreshCycle.queued = undefined;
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
