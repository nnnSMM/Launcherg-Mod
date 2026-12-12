<script lang="ts">
  import Modal from "@/components/UI/Modal.svelte";
  import QrCodeCanvas from "@/components/UI/QRCodeCanvas.svelte";
  import { showInfoToast } from "@/lib/toast";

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
    await navigator.clipboard.writeText(value);
    showInfoToast("クリップボードにコピーしました");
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
  <div class="space-y-4 text-text-primary">
    <div class="pairing-guide">
      <p>PCとスマホを同じWi-FiまたはVPNに接続し、スマホでQRコードを読み取ってください。</p>
      <p>VPNを使う場合はVPN側のアドレスを選びます。Windowsの確認が出たら、使用するネットワークでのアクセスを許可してください。</p>
    </div>
    {#if readyPromise}
      {#await readyPromise}
        <div class="flex flex-col items-center justify-center gap-5 w-full p-12">
          <div
            class="w-20 h-20 border-12px border-solid border-#D9D9D9 border-t-#2D2D2D border-t-rounded rounded-full animate-spin"
          />
          <div class="text-text-primary text-h3 font-bold">準備中</div>
        </div>
      {:then value}
        <div class="flex flex-col justify-center items-center gap-4">
          <button
            aria-label="接続先をコピー"
            on:click={() => copyUrlToClipboard(value)}
            class="flex hover:bg-bg-button rounded px-4 py-1 items-center gap-4 bg-inherit"
          >
            <div
              class="i-material-symbols-content-copy-outline-rounded w-5 h-5"
            />
            <div class="max-w-[360px] break-all text-left text-xs">
              {getDisplayUrl(value)}
            </div>
          </button>
          <QrCodeCanvas {value} />
          {#if addresses.length > 1}
            <label class="flex flex-col gap-2">接続するネットワーク
              <select class="rounded border border-border-primary bg-bg-secondary px-3 py-2" value={address ?? new URL(value).hostname.replace(/^\[|\]$/g, "")} on:change={event => { address=event.currentTarget.value; readyPromise=connectCompanion(id,seiyaUrl); }}>
                {#each addresses as entry}<option value={entry.address}>{entry.name} ({entry.address})</option>{/each}
              </select>
            </label>
          {/if}
          <div class="flex flex-wrap justify-center gap-3">
            <button type="button" class="rounded border border-border-primary px-3 py-2" on:click={() => readyPromise = connectCompanion(id, seiyaUrl)}>QRを再発行</button>
            <button type="button" class="rounded border border-border-primary px-3 py-2" on:click={async () => { const {skyWay}=await import("@/store/skyway"); skyWay.cleanup(); isOpen=false; }}>連携を停止</button>
          </div>
        </div>
      {:catch}
        <div role="alert" class="flex flex-col items-center gap-3 rounded-md border border-border-primary bg-bg-secondary p-4 text-center">
          <p>連携を開始できませんでした。PCのWi-Fi・VPN接続を確認して、もう一度お試しください。</p>
          <button type="button" class="rounded border border-border-primary bg-bg-button px-4 py-2 text-text-primary hover:bg-bg-button-hover" on:click={() => readyPromise = connectCompanion(id, seiyaUrl)}>再試行</button>
        </div>
      {/await}
    {/if}
  </div>
</Modal>

<style>
  .pairing-guide { line-height: 1.7; font-size: 15px; }
  .pairing-guide p + p { margin-top: 8px; color: rgb(var(--color-text-tertiary)); font-size: 13px; }
  button { font-size: 14px; }
  button:hover { background: rgb(var(--color-bg-tertiary)); }
</style>
