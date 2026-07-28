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
  const ELEMENT_REFRESH_DEADLINE_MS = 30_000;
  type QueuedElementRefresh = {
    workId: number;
    requestId: number;
    showLoadError: boolean;
  };
  type ElementRefreshCycle = {
    inFlight: number;
    isRecovering: boolean;
    queued?: QueuedElementRefresh;
    deadlineIds: Set<ReturnType<typeof setTimeout>>;
  };
  type InitialElementLoad = {
    workId: number;
    settled: boolean;
    attemptsStarted: number;
    activeAttempts: number;
    retryQueued: boolean;
    hasFirstError: boolean;
    firstError?: unknown;
    retryError?: unknown;
    deadlineId?: ReturnType<typeof setTimeout>;
    resolve: (element: CollectionElement) => void;
    reject: (error: unknown) => void;
  };
  const createElementRefreshCycle = (): ElementRefreshCycle => ({
    inFlight: 0,
    isRecovering: false,
    deadlineIds: new Set(),
  });
  let elementRefreshCycle = createElementRefreshCycle();
  let initialElementLoad: InitialElementLoad | undefined;
  let elementRequestsInFlight = 0;
  let allowSecondElementRequest = false;

  const isCurrentElementRefresh = (
    workId: number,
    requestId: number,
  ) =>
    !isDestroyed &&
    requestId === elementRefreshRequestId &&
    currentWork?.id === workId &&
    +params.id === workId;

  const applyElementRefreshError = (
    refresh: QueuedElementRefresh,
    error: unknown,
  ) => {
    if (!isCurrentElementRefresh(refresh.workId, refresh.requestId)) return;

    if (refresh.showLoadError) {
      reportError("work.load", error);
      errorMsg = getFriendlyErrorMessage(
        error,
        "ゲーム情報の読み込みに失敗しました",
      );
    } else {
      reportError("work.collection.refresh", error);
    }
  };

  const getElementRequestLimit = (cycle: ElementRefreshCycle) =>
    allowSecondElementRequest || cycle.isRecovering ? 2 : 1;

  const finishElementRequest = () => {
    elementRequestsInFlight -= 1;
    if (elementRequestsInFlight === 0) {
      allowSecondElementRequest = false;
    }
  };

  function pumpElementRequests() {
    if (isDestroyed) return;

    const initial = initialElementLoad;
    const hasQueuedInitialAttempt =
      initial !== undefined &&
      !initial.settled &&
      (initial.attemptsStarted === 0 ||
        (initial.retryQueued && initial.attemptsStarted === 1));
    if (
      hasQueuedInitialAttempt &&
      elementRequestsInFlight < getElementRequestLimit(elementRefreshCycle)
    ) {
      startInitialElementAttempt(initial);
      return;
    }

    pumpElementRefreshCycle(elementRefreshCycle);
  }

  function pumpElementRefreshCycle(cycle: ElementRefreshCycle) {
    if (
      isDestroyed ||
      cycle !== elementRefreshCycle ||
      cycle.queued === undefined
    ) {
      return;
    }

    const maxInFlight = cycle.isRecovering ? 2 : 1;
    if (
      cycle.inFlight >= maxInFlight ||
      elementRequestsInFlight >= getElementRequestLimit(cycle)
    ) {
      return;
    }

    const refresh = cycle.queued;
    cycle.queued = undefined;
    startElementRefresh(cycle, refresh);
  }

  function startElementRefresh(
    cycle: ElementRefreshCycle,
    refresh: QueuedElementRefresh,
  ) {
    cycle.inFlight += 1;
    elementRequestsInFlight += 1;
    let didReachDeadline = false;
    let didSettle = false;
    const deadlineId = setTimeout(() => {
      cycle.deadlineIds.delete(deadlineId);
      if (didSettle) return;

      didReachDeadline = true;
      cycle.isRecovering = true;
      applyElementRefreshError(
        refresh,
        new Error(
          `Collection element refresh deadline exceeded after ${ELEMENT_REFRESH_DEADLINE_MS}ms`,
        ),
      );
      pumpElementRequests();
    }, ELEMENT_REFRESH_DEADLINE_MS);
    cycle.deadlineIds.add(deadlineId);

    void commandGetCollectionElement(refresh.workId).then(
      (element) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        finishElementRequest();
        if (isCurrentElementRefresh(refresh.workId, refresh.requestId)) {
          currentElement = element;
          errorMsg = null;
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRequests();
      },
      (error) => {
        didSettle = true;
        clearTimeout(deadlineId);
        cycle.deadlineIds.delete(deadlineId);
        cycle.inFlight -= 1;
        finishElementRequest();
        if (!didReachDeadline) {
          applyElementRefreshError(refresh, error);
        }
        if (cycle.inFlight === 0) {
          cycle.isRecovering = false;
        }
        pumpElementRequests();
      },
    );
  }

  function settleInitialElementLoad(
    request: InitialElementLoad,
    element: CollectionElement,
  ) {
    request.settled = true;
    request.retryQueued = false;
    if (request.deadlineId !== undefined) {
      clearTimeout(request.deadlineId);
      request.deadlineId = undefined;
    }
    if (initialElementLoad === request) {
      initialElementLoad = undefined;
    }
    request.resolve(element);
  }

  function rejectInitialElementLoad(
    request: InitialElementLoad,
    error: unknown,
  ) {
    request.settled = true;
    request.retryQueued = false;
    if (request.deadlineId !== undefined) {
      clearTimeout(request.deadlineId);
      request.deadlineId = undefined;
    }
    if (initialElementLoad === request) {
      initialElementLoad = undefined;
    }
    request.reject(error);
  }

  function startInitialElementAttempt(request: InitialElementLoad) {
    const attemptIndex = request.attemptsStarted;
    request.attemptsStarted += 1;
    request.retryQueued = false;
    request.activeAttempts += 1;
    elementRequestsInFlight += 1;

    if (attemptIndex === 0) {
      request.deadlineId = setTimeout(() => {
        request.deadlineId = undefined;
        if (request.settled || request.attemptsStarted !== 1) return;

        request.retryQueued = true;
        allowSecondElementRequest = true;
        pumpElementRequests();
      }, ELEMENT_REFRESH_DEADLINE_MS);
    }

    void commandGetCollectionElement(request.workId).then(
      (element) => {
        request.activeAttempts -= 1;
        finishElementRequest();
        if (!request.settled) {
          settleInitialElementLoad(request, element);
        }
        pumpElementRequests();
      },
      (error) => {
        request.activeAttempts -= 1;
        finishElementRequest();
        if (attemptIndex === 0) {
          request.hasFirstError = true;
          request.firstError = error;
          if (request.deadlineId !== undefined) {
            clearTimeout(request.deadlineId);
            request.deadlineId = undefined;
          }
        } else {
          request.retryError = error;
        }

        if (!request.settled) {
          if (request.attemptsStarted === 1 && !request.retryQueued) {
            rejectInitialElementLoad(request, error);
          } else if (
            request.attemptsStarted === 2 &&
            request.activeAttempts === 0
          ) {
            rejectInitialElementLoad(
              request,
              request.hasFirstError ? request.firstError : request.retryError,
            );
          }
        }
        pumpElementRequests();
      },
    );
  }

  const requestInitialElement = (workId: number) => {
    let resolve!: (element: CollectionElement) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<CollectionElement>(
      (nextResolve, nextReject) => {
        resolve = nextResolve;
        reject = nextReject;
      },
    );
    const request: InitialElementLoad = {
      workId,
      settled: false,
      attemptsStarted: 0,
      activeAttempts: 0,
      retryQueued: false,
      hasFirstError: false,
      resolve,
      reject,
    };
    initialElementLoad = request;
    if (elementRequestsInFlight > 0) {
      allowSecondElementRequest = true;
    }
    pumpElementRequests();
    return promise;
  };

  const retireInitialElementLoad = () => {
    const request = initialElementLoad;
    if (request === undefined || request.settled) return;

    rejectInitialElementLoad(
      request,
      new Error("Initial collection element request retired"),
    );
  };

  const retireElementRefreshCycle = () => {
    elementRefreshCycle.queued = undefined;
    elementRefreshCycle.deadlineIds.forEach((deadlineId) => {
      clearTimeout(deadlineId);
    });
    elementRefreshCycle.deadlineIds.clear();
  };

  const queueElementRefresh = (
    workId: number,
    requestId: number,
    showLoadError: boolean,
  ) => {
    if (isDestroyed) return;

    const cycle = elementRefreshCycle;
    cycle.queued = { workId, requestId, showLoadError };
    pumpElementRequests();
  };

  const loadData = async (id: number) => {
    const requestId = ++loadRequestId;
    elementRefreshRequestId += 1;
    retireInitialElementLoad();
    retireElementRefreshCycle();
    elementRefreshCycle = createElementRefreshCycle();
    errorMsg = null;
    try {
      const w = await works.get(id);
      if (isDestroyed || requestId !== loadRequestId) return;
      if (!w) throw new Error("Work not found");
      const refreshRequestId = elementRefreshRequestId;
      try {
        const e = await requestInitialElement(w.id);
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
      retireInitialElementLoad();
      retireElementRefreshCycle();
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
