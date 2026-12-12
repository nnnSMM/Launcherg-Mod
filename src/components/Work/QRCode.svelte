<script lang="ts">
  import Modal from "@/components/UI/Modal.svelte";
  import QrCodeCanvas from "@/components/UI/QRCodeCanvas.svelte";
  import { showErrorToast, showInfoToast } from "@/lib/toast";

  export let isOpen: boolean;
  export let id: number | undefined = undefined;
  export let seiyaUrl: string = "";

  let readyPromise: Promise<string> | undefined = undefined;
  let readyRequestKey: string | undefined = undefined;
  let addresses: {name:string,address:string}[] = [];
  let address: string | undefined;

  const connectCompanion = async (workId: number | undefined, url: string) => {
    const { skyWay } = await import("@/store/skyway");
    addresses = await skyWay.lanAddresses();
    return skyWay.connectLan(workId, url, address);
  };

  $: {
    if (isOpen) {
      const nextRequestKey = `${id ?? "library"}:${seiyaUrl}`;
      if (readyRequestKey !== nextRequestKey) {
        readyRequestKey = nextRequestKey;
        readyPromise = connectCompanion(id, seiyaUrl);
      }
    } else {
      readyRequestKey = undefined;
      readyPromise = undefined;
    }
  }

  const copyUrlToClipboard = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showInfoToast("接続先をコピーしました");
    } catch {
      showErrorToast("接続先をコピーできませんでした。QRコードを読み取ってください。");
    }
  };

  const getDisplayUrl = (value: string) => {
    const url = new URL(value);
    url.searchParams.delete("authToken");
    if (url.hash.includes("lanToken=")) url.hash = "/companion";
    return `${url.origin}${url.pathname}${url.search}${url.hash}`;
  };
</script>

<Modal
  {isOpen}
  on:close={() => (isOpen = false)}
  on:cancel={() => (isOpen = false)}
  title="補助コントローラー連携"
  autofocusCloseButton
  withFooter={false}
>
  <div class="pairing">
    {#if readyPromise}
      {#await readyPromise}
        <div role="status" class="pairing-message">
          <span class="spinner" aria-hidden="true"></span>
          接続先を準備しています…
        </div>
      {:then value}
        <div class="pairing-content">
          <div class="code" role="img" aria-label="スマホで読み取る接続用QRコード">
            {#key value}
              <QrCodeCanvas {value} />
            {/key}
          </div>
          <div class="instructions">
            <h3>スマホでQRコードを読み取る</h3>
            <p>PCとスマホを同じWi-FiまたはVPNに接続してください。</p>
            {#if addresses.length > 1}
              <label>接続するネットワーク
                <select
                  value={address ?? new URL(value).hostname.replace(/^\[|\]$/g, "")}
                  on:change={event => {
                    address = event.currentTarget.value;
                    readyPromise = connectCompanion(id, seiyaUrl);
                  }}
                >
                  {#each addresses as entry}
                    <option value={entry.address}>{entry.name} ({entry.address})</option>
                  {/each}
                </select>
              </label>
            {/if}
            <button
              type="button"
              class="copy-url"
              aria-label="接続先をコピー"
              title="認証情報を含む接続先をコピー"
              on:click={() => copyUrlToClipboard(value)}
            >
              <span>{getDisplayUrl(value)}</span>
              <span class="i-material-symbols-content-copy-outline-rounded w-4 h-4" aria-hidden="true"></span>
            </button>
            <div class="controls">
              <button type="button" on:click={() => readyPromise = connectCompanion(id, seiyaUrl)}>
                <span class="i-material-symbols-refresh-rounded w-4 h-4" aria-hidden="true"></span>
                QRを再発行
              </button>
              <button type="button" on:click={async () => {
                const { skyWay } = await import("@/store/skyway");
                skyWay.cleanup();
                isOpen = false;
              }}>
                <span class="i-material-symbols-stop-circle-outline-rounded w-4 h-4" aria-hidden="true"></span>
                連携を停止
              </button>
            </div>
          </div>
        </div>
        <p class="network-help">
          {#if addresses.length > 1}VPNを使う場合はVPN側のアドレスを選びます。{/if}
          Windowsの確認が出たら、使用するネットワークでのアクセスを許可してください。
        </p>
      {:catch}
        <div role="alert" class="pairing-message">
          <p>連携を開始できませんでした。PCのWi-Fi・VPN接続を確認して、もう一度お試しください。</p>
          <button type="button" on:click={() => readyPromise = connectCompanion(id, seiyaUrl)}>再試行</button>
        </div>
      {/await}
    {/if}
  </div>
</Modal>

<style>
  .pairing { font-size: 14px; color: rgb(var(--color-text-primary)); }
  .pairing-content {
    display: grid;
    grid-template-columns: 42% minmax(0, 1fr);
    gap: 24px;
    align-items: center;
  }
  .code {
    display: grid;
    justify-self: center;
    width: min(100%, 260px);
    padding: 14px;
    border-radius: 10px;
    background: #f7f7f4;
    border: 1px solid var(--color-border-primary);
  }
  .instructions { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
  h3 { font-size: 16px; font-weight: 650; }
  p { color: rgb(var(--color-text-secondary)); }
  label { display: grid; gap: 5px; color: rgb(var(--color-text-tertiary)); font-size: 13px; }
  button, select {
    border-radius: 7px;
    border: 1px solid var(--color-border-primary);
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--color-text-primary));
    padding: 7px 11px;
    font-size: 13px;
    min-height: 36px;
    max-width: 100%;
  }
  select { min-width: 0; text-overflow: ellipsis; }
  select:focus-visible { outline: 2px solid rgb(var(--color-text-link)); }
  button { display: flex; align-items: center; justify-content: center; gap: 6px; background: transparent; }
  button:hover { background: rgb(var(--color-bg-tertiary)); }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; }
  .controls button { flex-grow: 1; }
  .copy-url {
    background: rgb(var(--color-bg-primary));
    color: rgb(var(--color-text-secondary));
    gap: 12px;
    justify-content: space-between;
    text-align: left;
    overflow-wrap: anywhere;
  }
  .copy-url span:last-child { flex: none; color: rgb(var(--color-text-link)); }
  .network-help {
    border-top: 1px solid var(--color-border-primary);
    padding-top: 14px;
    margin-top: 20px;
    color: rgb(var(--color-text-tertiary));
    font-size: 13px;
  }
  .pairing-message {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: min(270px, 48vh);
    gap: 16px;
    text-align: center;
  }
  .spinner {
    border: 3px solid var(--color-border-primary);
    border-top-color: rgb(var(--color-text-link));
    border-radius: 50%;
    width: 30px;
    height: 30px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .spinner { animation: spin .8s linear infinite; }
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (max-width: 640px) {
    .pairing-content { grid-template-columns: minmax(0, 1fr); gap: 18px; }
    .code { width: min(100%, 244px); }
  }
</style>
