<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import ModalBase from "@/components/UI/ModalBase.svelte";
  import { DialogTitle } from "@rgossiaux/svelte-headlessui";
  import { createEventDispatcher, tick } from "svelte";

  export let isOpen = false;
  export let autofocusCloseButton = false;
  export let maxWidth = "";
  export let headerClass = "";
  export let title = "";
  export let confirmText = "";
  export let cancelText = "キャンセル";
  export let withFooter = true;
  export let withContentPadding = true;
  export let fullmodal = false;
  export let confirmDisabled = false;
  export let footerButtonBorderless = false;

  let closeButton: HTMLButtonElement | null = null;
  $: if (isOpen && autofocusCloseButton) {
    void tick().then(() => closeButton?.focus());
  }

  const dispatcher = createEventDispatcher<{
    confirm: {};
    cancel: {};
    close: {};
  }>();
</script>

<ModalBase
  {isOpen}
  panelClass={maxWidth ? maxWidth : "max-w-160"}
  {fullmodal}
  on:close
>
  <div class="grid grid-rows-[min-content_1fr_min-content] h-full">
    <div
      class="modal-heading flex items-center bg-transparent border-b-1px border-solid border-border-primary rounded-t-md {headerClass}"
    >
      {#if title}
        <DialogTitle
          as="div"
          class="px-4 text-text-primary text-body font-medium"
        >{title}</DialogTitle>
      {:else}
        <DialogTitle as="div" class="sr-only">ダイアログ</DialogTitle>
      {/if}
      <button
        bind:this={closeButton}
        type="button"
        aria-label="閉じる"
        on:click={() => dispatcher("close")}
        class="ml-auto p-4 bg-transparent color-text-tertiary hover:color-text-primary transition-all"
        tabindex="0"
      >
        <div class="w-5 h-5 i-iconoir-cancel" />
      </button>
    </div>
    <div class:p-4={withContentPadding} class="overflow-y-auto">
      <slot />
    </div>
    {#if withFooter}
      <slot name="footer">
        <div class="modal-actions flex items-center p-4 border-t-1px border-solid border-border-primary bg-transparent">
          <div class="flex items-center ml-auto gap-2">
            <Button
              text={cancelText}
              borderless={footerButtonBorderless}
              on:click={() => dispatcher("cancel")}
            />
            <Button
              variant="success"
              disabled={confirmDisabled}
              text={confirmText}
              borderless={footerButtonBorderless}
              on:click={() => dispatcher("confirm")}
            />
          </div>
        </div>
      </slot>
    {/if}
  </div>
</ModalBase>
