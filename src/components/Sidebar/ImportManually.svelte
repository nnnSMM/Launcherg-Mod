<script lang="ts">
  import Input from "@/components/UI/Input.svelte";
  import InputPath from "@/components/UI/InputPath.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import { commandGetGameCandidates } from "@/lib/command";
  import { useImportManually } from "@/lib/importManually";
  import type { AllGameCacheOne } from "@/lib/types";
  import { createEventDispatcher, onDestroy } from "svelte";
  import { getFriendlyErrorMessage } from "@/lib/errors";
  import { showErrorToast, showInfoToast } from "@/lib/toast";

  export let isOpen: boolean;
  export let withInputPath = true;
  export let editing = false;
  export let cancelText = "キャンセル";

  const isDemoBuild = import.meta.env.BASE_URL === "./";
  const demoRegistrationDisabledMessage = "demo ではゲーム登録はできません。";

  export let idInput = isDemoBuild ? "12345" : "";
  export let path = isDemoBuild ? "C:\\game\\demo\\game.exe" : "";

  const dispather = createEventDispatcher<{
    confirm: {
      exePath: string | null;
      lnkPath: string | null;
      gameCache: AllGameCacheOne;
    };
    cancel: {};
  }>();

  let candidates: [number, string][] = [];
  let candidateRequestId = 0;
  let isLoadingCandidates = false;
  let candidateError = "";
  let candidateTimer: ReturnType<typeof setTimeout> | undefined;
  let isSubmitting = false;

  const resetCandidateLookup = () => {
    if (candidateTimer) clearTimeout(candidateTimer);
    candidateTimer = undefined;
    candidateRequestId += 1;
    isLoadingCandidates = false;
    candidateError = "";
    candidates = [];
  };

  const loadCandidates = async (requestId: number, requestedPath: string) => {
    try {
      const nextCandidates = await commandGetGameCandidates(requestedPath);
      if (requestId === candidateRequestId) {
        candidates = nextCandidates;
      }
    } catch (error) {
      if (requestId === candidateRequestId) {
        candidates = [];
        candidateError = getFriendlyErrorMessage(
          error,
          "候補の検索に失敗しました。パスを確認して再度お試しください。",
        );
      }
    } finally {
      if (requestId === candidateRequestId) {
        isLoadingCandidates = false;
      }
    }
  };

  const scheduleCandidateLookup = (requestedPath: string) => {
    if (candidateTimer) clearTimeout(candidateTimer);
    const requestId = ++candidateRequestId;
    isLoadingCandidates = true;
    candidateError = "";
    candidates = [];
    candidateTimer = setTimeout(() => {
      candidateTimer = undefined;
      void loadCandidates(requestId, requestedPath);
    }, 250);
  };

  $: if (isOpen && !isDemoBuild && path) {
    scheduleCandidateLookup(path);
  } else {
    resetCandidateLookup();
  }

  onDestroy(resetCandidateLookup);
  const clickCandidate = (id: number) => {
    idInput = `${id}`;
  };

  const { getNewCollectionElementByInputs } = useImportManually();
  const onConfirm = async () => {
    if (isSubmitting) return;
    if (isDemoBuild) {
      showInfoToast(demoRegistrationDisabledMessage);
      isOpen = false;
      return;
    }
    isSubmitting = true;
    try {
      const val = await getNewCollectionElementByInputs(idInput, path);
      if (val) {
        dispather("confirm", val);
      }
    } catch (error) {
      showErrorToast(
        getFriendlyErrorMessage(error, "ゲーム情報の取得に失敗しました。再度お試しください。"),
      );
    } finally {
      isSubmitting = false;
    }
  };
</script>

<Modal
  {isOpen}
  on:close={() => {
    if (!isSubmitting) isOpen = false;
  }}
  on:cancel={() => {
    if (!isSubmitting) dispather("cancel");
  }}
  title={editing ? "ゲームの登録内容を変更" : "ゲームを手動で追加"}
  confirmText={editing ? "変更を保存" : "追加"}
  {cancelText}
  footerButtonBorderless
  confirmDisabled={
    isSubmitting || (!isDemoBuild && (!idInput || (!path && withInputPath)))
  }
  on:confirm={onConfirm}
>
  <div class="space-y-4">
    {#if withInputPath}
      <InputPath
        {path}
        disabled={isDemoBuild || isSubmitting}
        label="ゲームの起動ファイル（.exe / .lnk / .url）"
        placeholder="C:\game\Monkeys!!\Monkeys!!.exe"
        browseButtonBorderless
        on:update={(e) => (path = e.detail.value)}
      />
    {/if}
    <div class="space-y-2">
      <Input
        bind:value={idInput}
        disabled={isDemoBuild}
        label="エロゲー批評空間 ID or URL"
        placeholder="17909 or https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=17909"
        on:update={(e) => (idInput = e.detail.value)}
      />
      {#if isLoadingCandidates}
        <p class="text-body2 text-text-tertiary" role="status">候補を検索中…</p>
      {:else if candidateError}
        <p class="text-body2 text-accent-error" role="alert">{candidateError}</p>
      {:else if candidates.length !== 0}
        <div class="space-y-1 pl-2">
          <h4 class="text-text-primary text-body font-medium mb-1">候補</h4>
          <div class="w-full">
            {#each candidates as [id, gamename] (id)}
              <button
                type="button"
                disabled={isSubmitting}
                class={`rounded hover:bg-bg-button-hover transition-all px-4 block max-w-full ${
                  idInput === `${id}` ? "bg-bg-button" : "bg-inherit"
                }`}
                on:click={() => clickCandidate(id)}
              >
                <div
                  class="text-text-secondary text-left text-body2 overflow-ellipsis whitespace-nowrap overflow-hidden w-full"
                >
                  {gamename}
                </div>
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </div>
</Modal>
