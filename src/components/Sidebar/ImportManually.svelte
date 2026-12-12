<script lang="ts">
  import Input from "@/components/UI/Input.svelte";
  import InputPath from "@/components/UI/InputPath.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import { commandGetGameCandidates } from "@/lib/command";
  import { useImportManually } from "@/lib/importManually";
  import type { AllGameCacheOne } from "@/lib/types";
  import { createEventDispatcher, onDestroy, tick } from "svelte";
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

  $: if (isOpen && !isDemoBuild && path?.trim()) {
    scheduleCandidateLookup(path);
  } else {
    resetCandidateLookup();
  }

  onDestroy(resetCandidateLookup);
  const focusInput = (node: HTMLElement) => {
    void tick().then(() => {
      if (!isOpen) return;
      const fields = Array.from(node.querySelectorAll<HTMLInputElement>("input:enabled"));
      (fields.find(field => !field.value) ?? fields[0])?.focus();
    });
  };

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
  confirmText={isSubmitting ? "確認中…" : editing ? "変更を保存" : "追加"}
  {cancelText}
  footerButtonBorderless
  confirmDisabled={
    isSubmitting || (!isDemoBuild && (!idInput.trim() || (withInputPath && !path?.trim())))
  }
  on:confirm={onConfirm}
>
  <div class="registration-fields" use:focusInput>
    {#if withInputPath}
      <InputPath
        {path}
        disabled={isDemoBuild || isSubmitting}
        label="ゲームの起動ファイル"
        hint=".exe / .lnk / .url"
        placeholder="C:\Games\Monkeys!!\game.exe"
        browseButtonBorderless
        on:update={(e) => (path = e.detail.value)}
      />
    {/if}
    <div class="space-y-2">
      <Input
        bind:value={idInput}
        disabled={isDemoBuild || isSubmitting}
        label="エロゲー批評空間の作品IDまたはURL"
        placeholder="17909 または作品ページのURL"
        on:update={(e) => (idInput = e.detail.value)}
      />
      {#if !isDemoBuild && (withInputPath || path?.trim())}
        <p role="status" class="lookup-state">
          {#if !path?.trim()}
            起動ファイルを選ぶと作品の候補が表示されます。
          {:else if isLoadingCandidates}
            作品の候補を検索中…
          {:else if candidateError}
            <span class="text-accent-error">{candidateError}</span>
          {:else if candidates.length}
            作品の候補<span class="count">{candidates.length}件</span>
          {:else}
            候補が見つかりません。作品IDまたはURLを入力してください。
          {/if}
        </p>
      {/if}
      {#if candidates.length}
        <div class="candidates" role="group" aria-label="作品の候補">
          {#each candidates as [id, gamename] (id)}
            <button
              type="button"
              disabled={isSubmitting}
              title={`${gamename}（ID ${id}）`}
              aria-pressed={idInput === `${id}`}
              on:click={() => clickCandidate(id)}
            >
              <span class="truncate">{gamename}</span>
              <span class="game-id">ID {id}</span>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m2.5 8.5 3.5 3.4 7.5-8" stroke="currentColor" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</Modal>

<style>
  .registration-fields { display: flex; flex-direction: column; gap: 18px; }
  .lookup-state {
    color: rgb(var(--color-text-tertiary));
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
    font-variant-numeric: tabular-nums;
  }
  .count { margin-left: 8px; font-size: 12px; }
  .candidates { padding: 4px; border: 1px solid var(--color-border-primary); border-radius: 11px; }
  .candidates button {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 16px;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    min-height: 36px;
    border-radius: 7px;
    background: transparent;
    text-align: left;
    color: rgb(var(--color-text-secondary));
    font-size: 13px;
    line-height: 1.5;
  }
  .candidates button:hover:enabled { background: rgb(var(--color-bg-tertiary)); }
  .candidates button[aria-pressed="true"] {
    background: rgba(var(--color-text-link), .13);
    color: rgb(var(--color-text-primary));
    font-weight: 600;
  }
  .game-id { font-size: 12px; font-variant-numeric: tabular-nums; color: rgb(var(--color-text-tertiary)); }
  svg { color: rgb(var(--color-text-link)); }
  [aria-pressed="false"] svg { visibility: hidden; }
  @media (max-height: 550px) { .registration-fields { gap: 12px; } }
</style>
