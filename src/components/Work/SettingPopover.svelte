<script lang="ts">
  import OptionButton from "@/components/UI/OptionButton.svelte";
  import Button from "@/components/UI/Button.svelte";
  import { createEventDispatcher, onMount } from "svelte";
  import { commandDiscordWorkSettings, commandSetDiscordWorkMode, type DiscordMode, type DiscordWorkSettings } from "@/lib/command";
  import { getFriendlyErrorMessage } from "@/lib/errors";

  export let gameId: number;

  let discord: DiscordWorkSettings | undefined;
  let saving = false;
  let disposed = false;
  let errorMessage = "";
  const isPublicDemo = __PUBLIC_DEMO_BUILD__;

  async function loadDiscord() {
    try {
      const view = await commandDiscordWorkSettings(gameId);
      if (!disposed) discord = view;
    } catch {
      if (!disposed) errorMessage = "作品の共有設定を読み込めませんでした。メニューを開き直してください。";
    }
  }

  async function changeDiscord(select: HTMLSelectElement) {
    if (!discord || saving) return;
    const mode = select.value as DiscordMode;
    select.value = discord.mode;
    await saveDiscord(mode);
  }

  async function saveDiscord(mode: DiscordMode) {
    if (!discord || saving) return;
    saving = true;
    errorMessage = "";
    try { await commandSetDiscordWorkMode(discord.token, mode); }
    catch (error) {
      if (!disposed) errorMessage = getFriendlyErrorMessage(error, "作品の共有設定を保存できませんでした");
    }
    if (!disposed) await loadDiscord();
    saving = false;
  }

  onMount(() => {
    if (!isPublicDemo) void loadDiscord();
    return () => { disposed = true; };
  });

  const dispatcher = createEventDispatcher<{
    selectChange: {};
    selectDelete: {};
    selectOpen: {};
    selectOtherInfomation: {};
    selectShortcut: {};
    close: {};
  }>();
</script>

<div class="py-1">
  {#if !isPublicDemo}
    <div class="px-3 py-2 space-y-1">
      <label class="text-body2 flex flex-col gap-1">
        Discordでの共有
        <select class="rounded bg-bg-secondary text-text-primary p-1" disabled={!discord || saving}
          value={discord?.mode ?? "auto"} on:change={(event) => void changeDiscord(event.currentTarget)}>
          <option value="auto">自動</option>
          <option value="share" disabled={!discord?.canShare}>作品名を共有</option>
          <option value="anonymous">匿名で共有</option>
          <option value="off">送信しない</option>
        </select>
      </label>
      {#if discord?.mode === "share" && (!discord.approvalCurrent || !discord.canShare)}
        <p class="text-body2">現在は匿名で共有します。</p>
      {/if}
      <p class="text-body2">手動で共有すると、ゲーム独自の活動表示と重複する場合があります。</p>
      {#if saving}<p role="status" class="text-body2">設定を確認中</p>{/if}
      {#if discord?.failedMode}
        <p role="status" class="text-body2">設定の保存に失敗したため送信は停止しています。</p>
        <Button text="保存を再試行" disabled={saving} on:click={() => { if (discord?.failedMode) void saveDiscord(discord.failedMode); }} />
      {/if}
      {#if errorMessage}<p role="alert" class="text-body2">{errorMessage}</p>{/if}
    </div>
  {/if}
  <OptionButton
    text="このゲームをショートカットに設定"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectShortcut");
    }}
  />
  <OptionButton
    text="ゲームのフォルダーを開く"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectOpen");
    }}
  />
  <OptionButton
    text="ゲームの場所を変更"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectChange");
    }}
  />
  <OptionButton
    text="別のゲームに変更する"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectChange");
    }}
  />
  <OptionButton
    text="登録したゲームから削除する"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectDelete");
    }}
  />
  <OptionButton
    text="その他の情報"
    on:click={() => {
      dispatcher("close");
      dispatcher("selectOtherInfomation");
    }}
  />
</div>
