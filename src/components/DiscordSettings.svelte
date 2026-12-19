<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import type { DiscordPresenceStatus } from "@/lib/command";
  import { changeDiscord, discordPresence, refreshDiscord } from "@/store/discordPresence";

  export let panel = false;
  export let compact = false;
  let showDiscordDetails = false;
  $: scopeId = panel ? "discord-panel-scope" : "discord-scope";
  $: ({ status: discord, pending: discordPending, error: discordError, loadFailed: discordLoadFailed } = $discordPresence);

  const discordStatusText: Record<DiscordPresenceStatus["connection"], string> = {
    idle: "ゲームの起動待ち",
    waitingForGame: "ゲームの起動を確認中",
    connecting: "Discordに接続中",
    connected: "Discordに接続済み",
    disconnected: "Discordに接続できません。デスクトップ版Discordを起動して再試行してください。",
    rejected: "Discordが接続を拒否しました",
    clearing: "送信停止・Discordの活動を解除中",
    clearUnconfirmed: "送信停止・解除未確認",
    settingsUnavailable: "作品の共有設定を確認できないため送信停止",
  };

  $: discordActive = discord?.available && discord.enabled && !discordLoadFailed
    && !discord.recovery && !discord.saveFailed;
  $: discordClearing = discord?.connection === "clearing" || discord?.connection === "clearUnconfirmed";
  $: discordRetryable = discord?.available && (discord.connection === "clearUnconfirmed"
    || (discordActive && ["disconnected", "rejected", "settingsUnavailable"].includes(discord.connection)));
</script>

<section class="discord-settings" class:panel class:compact aria-label="Discord連携">
  <div class="discord-row">
    <div class="discord-heading">
      <h2><span class="i-iconoir-discord" aria-hidden="true"></span>Discord連携</h2>
      <button type="button" class="guide" aria-expanded={showDiscordDetails} on:click={() => showDiscordDetails = !showDiscordDetails}>
        共有の詳細 <LibraryIcon name="down" size={16} />
      </button>
    </div>
    <p class="discord-scope" id={scopeId}>プレイ中の作品名・表紙・経過時間を共有します。</p>
    {#if discord && discordActive && !discordClearing && !discordRetryable}
      <span class="connection" class:connected={discord.connection === "connected"} role="status">{discordStatusText[discord.connection]}</span>
    {/if}
    <div class="discord-controls" class:paused={discord?.recovery || discord?.saveFailed}>
      {#if discordLoadFailed}
        <Button text="再読み込み" on:click={() => void refreshDiscord()} />
      {:else if !discord}
        <Skeleton width="72px" height="22px" />
      {:else if discord.recovery || discord.saveFailed}
        <div class="discord-actions">
          {#if discord.available}
            <Button text="共有を再開" disabled={!!discordPending || discord.saving} on:click={() => void changeDiscord("enable")} />
          {/if}
          <Button text="オフにする" disabled={!!discordPending} on:click={() => void changeDiscord("disable")} />
        </div>
      {:else if discord.available || discord.enabled}
        <button type="button" class="discord-switch" role="switch" aria-label="Discord連携"
          aria-checked={discord.enabled} aria-busy={!!discordPending || discord.saving} aria-describedby={scopeId}
          disabled={!!discordPending || discord.saving}
          on:click={() => void changeDiscord(discord?.enabled ? "disable" : "enable")}>
          {discord.enabled ? "オン" : "オフ"}
          <span aria-hidden="true"></span>
        </button>
      {/if}
    </div>
  </div>
  {#if showDiscordDetails}
    <div class="instructions">
      <p>Steam・DMMや今後追加するゲームも対象です。作品ページの歯車 →「Discord連携」で、作品ごとに「匿名で共有」「送信しない」を選べます。</p>
      <p>表紙にはカタログの画像URLを使います。PC内の画像は送信しません。表紙の内容は自動判定されません。</p>
    </div>
  {/if}
  {#if discordLoadFailed}
    <div class="discord-actions">
      <p role="alert">Discord設定を読み込めませんでした。</p>
      <Button text="共有を停止" disabled={!!discordPending} on:click={() => void changeDiscord("disable")} />
    </div>
  {:else if discord}
    {#if !discord.available}
      <p role="status">DiscordのApplication IDが未設定または無効です。</p>
    {/if}
    {#if discordPending === "retry"}
      <p role="status">再試行中…</p>
    {:else if discord.recovery}
      <p role="status">前回の設定を確認できなかったため、共有を停止しています。</p>
    {:else if discord.saveFailed}
      <p role="alert">設定の保存に失敗しました。共有を停止しています。</p>
    {:else if discord.guardedWrites && !discord.saving && !discordPending}
      <p role="status">未確定の作品設定があります。対象作品のメニューから設定を確認してください。</p>
    {/if}
    {#if discordClearing || discordRetryable}
      <div class="discord-actions">
        <p role="status">{discordStatusText[discord.connection]}</p>
        {#if discordRetryable}
          <Button text="再試行" disabled={!!discordPending} on:click={() => void changeDiscord("retry")} />
        {/if}
      </div>
    {/if}
  {/if}
  {#if discordError}<p role="alert">{discordError}</p>{/if}
</section>

<style>
  .discord-settings {
    --focus: var(--highlight, rgb(var(--color-text-link)));
    --hint-color: rgb(var(--color-text-tertiary));
    color: rgb(var(--color-text-primary));
    margin: 16px 0 24px;
    padding: 14px 18px 18px;
    border: 1px solid var(--color-border-primary);
    border-radius: 10px;
    background: rgb(var(--color-bg-secondary));
    overflow-wrap: anywhere;
  }
  .discord-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    column-gap: 18px;
    row-gap: 4px;
  }
  .discord-heading, .discord-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
  }
  .discord-controls { grid-column: 3; grid-row: 1 / 3; }
  .discord-scope { grid-column: 1; color: var(--hint-color); font-size: 13px; line-height: 1.65; }
  .connection {
    grid-column: 2;
    grid-row: 1 / 3;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    color: rgb(var(--color-text-secondary));
  }
  .connection::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--focus); }
  .connection.connected::before { background: rgb(var(--color-accent-success)); }
  .compact .discord-row { grid-template-columns: minmax(0, 1fr) auto; column-gap: 6px; }
  .compact .discord-controls { grid-column: 2; grid-row: 1; }
  .compact .discord-controls.paused, .compact .discord-scope, .compact .connection { grid-column: 1 / -1; grid-row: auto; }
  .compact .discord-heading { column-gap: 4px; }
  .discord-settings.compact { padding: 12px; }
  .compact .discord-row .guide, .compact .discord-switch { padding-inline: 2px; }
  .discord-settings .instructions { border: 0; border-top: 1px solid var(--color-border-primary); padding: 8px 0 0; }
  .discord-settings [role="status"], .discord-settings [role="alert"] {
    margin-top: 6px;
    font-size: 13px;
    color: rgb(var(--color-text-secondary));
  }
  .discord-switch { flex-shrink: 0; background: transparent; padding-inline: 6px; gap: 10px; }
  .discord-switch:focus-visible { outline: 2px solid var(--focus); }
  .discord-switch:disabled { cursor: wait; }
  .discord-switch span {
    box-sizing: border-box;
    display: block;
    width: 38px;
    padding: 3px;
    border-radius: 12px;
    background: rgb(var(--color-text-tertiary));
  }
  .discord-switch span::before {
    content: "";
    display: block;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: white;
    box-shadow: 0 1px 3px rgb(0 0 0 / 20%);
  }
  .discord-switch[aria-checked="true"] span { background: var(--focus); }
  .discord-switch[aria-checked="true"] span::before { transform: translateX(16px); }
  h2 { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 650; }
  .i-iconoir-discord { font-size: 21px; color: var(--focus); }
  .discord-settings.panel { width: min(396px, calc(100vw - 22px)); margin: 0; border: none; background: transparent; }
  .instructions { margin-top: 12px; }
  .instructions p { margin: 4px 0 0; color: var(--hint-color); font-size: 13px; line-height: 1.65; }
  button { display: inline-flex; align-items: center; justify-content: center; min-height: 34px; border-radius: 7px; font-size: 13px; font-weight: 550; color: rgb(var(--color-text-secondary)); }
  button:hover { background: rgb(var(--color-bg-button-hover)); color: rgb(var(--color-text-primary)); }
  .guide { padding: 6px 8px; gap: 5px; color: var(--focus); background: transparent; }
  .guide[aria-expanded="true"] :global(svg) { transform: rotate(180deg); }
  .guide:hover { background: rgb(var(--color-bg-tertiary)); }
</style>
