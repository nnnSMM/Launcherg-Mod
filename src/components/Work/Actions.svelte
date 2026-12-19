<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { convertFileSrc } from "@tauri-apps/api/core";
  import Button from "@/components/UI/Button.svelte";
  import PlayButton from "@/components/Work/PlayButton.svelte";
  import {
    commandOpenFolder,
    commandResumePauseTracking,
    commandUpdateElementLike,
    commandSetAppSetting,
  } from "@/lib/command";
  import { showErrorToast, showInfoToast } from "@/lib/toast";
  import {
    classifyError,
    getFriendlyErrorMessage,
    reportError,
  } from "@/lib/errors";
  import { localStorageWritable } from "@/lib/utils";
  import ButtonCancel from "@/components/UI/ButtonCancel.svelte";
  import { sidebarCollectionElements } from "@/store/sidebarCollectionElements";
  import APopover from "@/components/UI/APopover.svelte";
  import SettingPopover from "@/components/Work/SettingPopover.svelte";
  import ImportManually from "@/components/Sidebar/ImportManually.svelte";
  import { deleteTab, tabs, selected } from "@/store/tabs";
  import DeleteElement from "@/components/Work/DeleteElement.svelte";
  import type { AllGameCacheOne } from "@/lib/types";
  import OtherInformation from "@/components/Work/OtherInformation.svelte";
  import { completeCollectionElementReplacement } from "@/lib/completeCollectionElementReplacement";
  import { launchGame, startingGameIds } from "@/store/startProcessMap";
  import { trackingState } from "@/store/trackingState";

  export let id: number;
  export let sticky = false;

  const dispatch = createEventDispatcher<{
    scrollToTop: void;
  }>();

  $: element = $sidebarCollectionElements.find((e) => e.id === id);

  $: isLike = !!element?.likeAt;
  $: isInstalled = !!(element?.exePath || element?.lnkPath);
  $: session = $trackingState?.sessions.find((entry) => entry.gameId === id);
  $: isLaunching = $startingGameIds.has(id);
  $: stickyImageSrc = element?.icon
    ? `${convertFileSrc(element.icon)}?v=${element.updatedAt}`
    : element?.thumbnail
      ? `${convertFileSrc(element.thumbnail)}?v=${element.updatedAt}`
      : "/images/dummy_thumbnail.svg";

  const isAdminRecord = localStorageWritable<Record<number, boolean>>(
    "play-admin-cache",
    {},
  );

  const setAsShortcutGame = async () => {
    try {
      await commandSetAppSetting("shortcut_game_id", id.toString());
      showInfoToast("ショートカットに設定しました。");
    } catch (e) {
      reportError("shortcutGame.set", e);
      showErrorToast(getFriendlyErrorMessage(e, "ショートカット対象ゲームの保存に失敗しました"));
    }
  };

  const play = async (isAdmin: boolean | undefined) => {
    if (isLaunching) return;
    void sidebarCollectionElements.refetch().catch((error) => {
      reportError("game.play.refresh", error);
    });
    if (isAdmin !== undefined) {
      isAdminRecord.update((v) => {
        v[id] = isAdmin;
        return v;
      });
    }
    let _isAdmin: boolean = isAdmin ?? false;
    if (isAdmin === undefined) {
      const cache = $isAdminRecord[id];
      if (cache) {
        _isAdmin = cache;
      }
    }
    try {
      await launchGame(id, _isAdmin);
    } catch (e) {
      reportError("game.play.detail", e);
      if (classifyError(e) === "notFound") {
        showErrorToast(getFriendlyErrorMessage(e, "ゲームの起動に失敗しました"));
        isOpenImportManually = true;
      } else {
        showErrorToast(getFriendlyErrorMessage(e, "ゲームの起動に失敗しました"));
      }
    }
  };

  const handlePlayClick = (
    e: CustomEvent<{ isAdmin: boolean | undefined }>,
  ) => {
    if (isInstalled) {
      play(e.detail.isAdmin);
    } else {
      isOpenImportManually = true;
    }
  };

  const likeUpdatesInFlight = new Set<number>();
  const toggleLike = async () => {
    const workId = id;
    if (likeUpdatesInFlight.has(workId)) return;
    const targetLike = !$sidebarCollectionElements.find((e) => e.id === workId)?.likeAt;
    likeUpdatesInFlight.add(workId);
    try {
      await commandUpdateElementLike(workId, targetLike);
      sidebarCollectionElements.updateLike(workId, targetLike);
    } catch (error) {
      reportError("game.like.update", error);
      showErrorToast(getFriendlyErrorMessage(error, "お気に入りの更新に失敗しました"));
    } finally {
      likeUpdatesInFlight.delete(workId);
    }
  };

  let isOpenImportManually = false;
  const onChangeGame = async (arg: {
    exePath: string | null;
    lnkPath: string | null;
    gameCache: AllGameCacheOne;
  }) => {
    const currentTabId = $tabs[$selected]?.id;
    try {
      const { refreshError } = await completeCollectionElementReplacement({
        currentId: id,
        replacement: arg,
        currentTabId,
        refetch: () => sidebarCollectionElements.refetch(),
        closeTab: deleteTab,
      });
      isOpenImportManually = false;
      if (refreshError) {
        reportError("game.replace.refresh", refreshError);
        showErrorToast(
          getFriendlyErrorMessage(
            refreshError,
            "ゲーム差替え後の一覧更新に失敗しました",
          ),
        );
      }
    } catch (error) {
      reportError("game.replace", error);
      showErrorToast(
        getFriendlyErrorMessage(error, "ゲームの差替えに失敗しました"),
      );
    }
  };

  let isOpenDelete = false;
  let isOpenOtherInformation = false;
  let resuming = false;

  const resumeTracking = async () => {
    if (resuming || session?.phase !== "tracking" || !session.isPaused) return;
    resuming = true;
    try {
      await commandResumePauseTracking(session.gameId, session.sessionId);
    } catch (error) {
      reportError("game.tracking.resume", error);
      showErrorToast(getFriendlyErrorMessage(error, "計測を再開できませんでした"));
    } finally {
      resuming = false;
    }
  };
</script>

{#if element}
  <div
    class="w-full min-w-0 flex sm:flex-row sm:items-center"
    class:items-center={sticky}
    class:flex-col={!sticky}
    class:gap-2={!sticky}
  >
    <div
      class="min-w-0 flex items-center"
      class:w-full={sticky}
      class:gap-5={sticky}
      class:flex-wrap={!sticky}
      class:gap-2={!sticky}
    >
      <div
        class:contents={!sticky}
        class:min-w-0={sticky}
        class:shrink-0={sticky}
      >
        {#if session?.phase === "tracking" && session.isPaused}
          <Button
            text="計測を再開"
            leftIcon="i-material-symbols-play-arrow-rounded"
            variant="success"
            appendClass="!h-9 !min-w-34 justify-center px-3"
            disabled={resuming}
            on:click={resumeTracking}
          />
        {:else if isInstalled}
          <PlayButton
            text={session?.phase === "tracking" ? "ゲームに戻る" : "プレイ"}
            icon={session?.phase === "tracking" ? "i-material-symbols-power-rounded" : "i-material-symbols-play-arrow-rounded"}
            variant="success"
            wrapperClass="shrink-0"
            buttonClass="!h-9 !min-w-34 justify-center px-3"
            menuClass="h-9 w-9"
            disabled={isLaunching}
            on:play={handlePlayClick}
          />
        {:else}
          <Button
            text="パスを設定"
            leftIcon="i-material-symbols-folder-open-rounded"
            variant="warning"
            appendClass="h-9 justify-center px-3"
            wrappable
            on:click={() => (isOpenImportManually = true)}
          />
        {/if}
      </div>

      {#if sticky}
        <div class="min-w-0 flex flex-1 items-center gap-2">
          <img
            src={stickyImageSrc}
            alt=""
            class="h-8 w-8 shrink-0 rounded object-cover bg-bg-secondary ring-1 ring-white/10"
            on:error={(event) => {
              if (event.currentTarget instanceof HTMLImageElement) {
                event.currentTarget.src = "/images/dummy_thumbnail.svg";
              }
            }}
          />
          <span
            class="min-w-0 truncate text-body2 font-semibold text-text-primary"
            title={element.gamename}
          >{element.gamename}</span>
        </div>
      {/if}

      <div
        class:contents={!sticky}
        class:flex={sticky}
        class:shrink-0={sticky}
        class:items-center={sticky}
        class:gap-2={sticky}
      >
        <APopover focusOptions let:close centered placement="more-space">
          <ButtonCancel
            icon="i-material-symbols-settings-rounded"
            iconClass="h-6 w-6"
            ariaLabel="その他の操作"
            slot="button"
          />
          {#key id}
          <SettingPopover gameId={id}
            canOpenFolder={!!(element.exePath || element.lnkPath)}
            on:close={() => close(null)}
            on:selectChange={() => (isOpenImportManually = true)}
            on:selectDelete={() => (isOpenDelete = true)}
            on:selectOpen={() => {
              const path = element?.exePath ?? element?.lnkPath;
              if (path) commandOpenFolder(path);
            }}
            on:selectOtherInfomation={() => (isOpenOtherInformation = true)}
            on:selectShortcut={setAsShortcutGame}
          />
          {/key}
        </APopover>
        {#if sticky}
          <ButtonCancel
            icon="i-material-symbols-arrow-upward-rounded"
            iconClass="h-5 w-5"
            ariaLabel="ページ上部へ戻る"
            on:click={() => dispatch("scrollToTop")}
          />
        {/if}
        <ButtonCancel
          icon={isLike
            ? "i-material-symbols-favorite-rounded"
            : "i-material-symbols-favorite-outline-rounded"}
          colorClass={isLike
            ? "color-text-primary hover:color-text-primary"
            : "color-text-tertiary hover:color-text-primary"}
          ariaLabel={isLike ? "お気に入りを解除" : "お気に入りに追加"}
          on:click={toggleLike}
        />
      </div>
    </div>
  </div>

  <ImportManually
    editing
    bind:isOpen={isOpenImportManually}
    idInput={`${id}`}
    path={element.exePath ?? element.lnkPath}
    on:confirm={(e) => onChangeGame(e.detail)}
    on:cancel={() => (isOpenImportManually = false)}
  />
  <DeleteElement bind:isOpen={isOpenDelete} {element} />
  <OtherInformation bind:isOpen={isOpenOtherInformation} {element} />
{/if}
