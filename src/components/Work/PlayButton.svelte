<script lang="ts">
  import APopover from "@/components/UI/APopover.svelte";
  import Button from "@/components/UI/Button.svelte";
  import ButtonBase from "@/components/UI/ButtonBase.svelte";
  import PlayPopover from "@/components/Work/PlayPopover.svelte";
  import { createEventDispatcher } from "svelte";

  export let text: string = "Play";
  export let icon: string = "i-material-symbols-power-rounded";
  export let variant:
    | "success"
    | "primary"
    | "warning"
    | "error"
    | "normal" = "success";
  export let wrapperClass = "";
  export let buttonClass = "";
  export let menuClass = "h-8 w-8";
  export let wrappable = false;
  export let disabled = false;

  const dispather = createEventDispatcher<{
    play: { isAdmin: boolean | undefined };
  }>();
</script>

<div class={`flex items-center min-w-0 ${wrapperClass}`}>
  <Button
    appendClass={`rounded-r-0 ${buttonClass}`}
    leftIcon={icon}
    text={disabled ? "起動中…" : text}
    {variant}
    {wrappable}
    {disabled}
    on:click={() => dispather("play", { isAdmin: undefined })}
  />
  <APopover focusOptions let:open let:close>
    <ButtonBase
      appendClass={`flex items-center justify-center rounded-l-0 ${menuClass}`}
      ariaLabel="起動方法を選択"
      tooltip={{
        content: "起動方法を選択",
        placement: "bottom",
        theme: "default",
        delay: 1000,
      }}
      {variant}
      {disabled}
      slot="button"
    >
      <div
        class="color-text-white w-5 h-5 i-material-symbols-arrow-drop-down"
        class:rotate-180={open}
      />
    </ButtonBase>
    <PlayPopover
      on:close={() => close(null)}
      on:play={() => {
        dispather("play", { isAdmin: false });
      }}
      on:playAdmin={() => {
        dispather("play", { isAdmin: true });
      }}
    />
  </APopover>
</div>
