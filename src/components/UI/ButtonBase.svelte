<script lang="ts">
  import type { Instance as TippyInstance, Props as TippyOption } from "tippy.js";
  export let appendClass = "";
  export let type: "button" | "submit" | undefined = undefined;
  export let tooltip: Partial<TippyOption> | undefined = undefined;
  export let disabled = false;
  export let borderless = false;
  export let ariaLabel: string | undefined = undefined;

  const createTooltipOptions = (
    value: Partial<TippyOption>,
  ): Partial<TippyOption> => ({
    placement: "right",
    theme: "default",
    arrow: false,
    delay: [160, 0],
    duration: [100, 70],
    ...value,
  });

  const tooltipAction = (
    node: HTMLElement,
    currentTooltip: Partial<TippyOption> | undefined,
  ) => {
    let instance: TippyInstance | null = null;
    let destroyed = false;

    const destroyInstance = () => {
      instance?.destroy();
      instance = null;
    };

    const ensureInstance = async (value: Partial<TippyOption> | undefined) => {
      if (!value || instance || destroyed) {
        return;
      }
      const { default: tippy } = await import("tippy.js");
      if (!currentTooltip || instance || destroyed) {
        return;
      }
      instance = tippy(node, createTooltipOptions(currentTooltip));
    };

    void ensureInstance(currentTooltip);

    return {
      update(nextTooltip: Partial<TippyOption> | undefined) {
        currentTooltip = nextTooltip;
        if (!currentTooltip) {
          destroyInstance();
          return;
        }
        if (!instance) {
          void ensureInstance(currentTooltip);
          return;
        }
        instance.setProps(createTooltipOptions(currentTooltip));
      },
      destroy() {
        destroyed = true;
        destroyInstance();
      },
    };
  };

  export let variant: Variant = "normal";

  let buttonVariantClass = "";
  $: {
    switch (variant) {
      case "normal":
        buttonVariantClass =
          "bg-bg-button border border-border-button border-opacity-10 border-solid text-text-primary hover:border-border-button-hover hover:bg-bg-button-hover";
        break;
      case "accent":
        buttonVariantClass =
          "bg-bg-button border border-border-button border-opacity-10 border-solid text-accent-accent hover:border-accent-accent hover:bg-accent-accent hover:text-text-secondary";
        break;
      case "error":
        buttonVariantClass =
          "bg-bg-button border border-border-button border-opacity-10 border-solid text-accent-error hover:border-accent-error hover:bg-accent-error hover:text-text-secondary";
        break;
      case "success":
        buttonVariantClass = disabled
          ? "bg-bg-success-disabled border border-solid border-border-success-disabled text-text-success-disabled"
          : "bg-accent-success border border-solid border-accent-success text-text-white hover:bg-bg-success-hover";
        break;
      case "warning":
        buttonVariantClass =
          "bg-bg-button border border-border-button border-opacity-10 border-solid text-accent-warning hover:border-accent-warning hover:bg-accent-warning hover:text-text-secondary";
        break;
      case "primary":
        buttonVariantClass = disabled
          ? "bg-bg-button border border-solid border-border-button text-text-tertiary"
          : "bg-accent-primary border border-solid border-accent-primary text-text-white hover:bg-accent-primary-hover";
        break;
      default: {
        const _: never = variant;
        break;
      }
    }
  }

  $: borderlessClass = borderless
    ? "!border-transparent !border-opacity-0 hover:!border-transparent hover:!border-opacity-0"
    : "";
</script>

<button
  use:tooltipAction={tooltip}
  {type}
  {disabled}
  aria-label={ariaLabel}
  data-variant={variant}
  class={`ui-button rounded transition-all ${buttonVariantClass} ${borderlessClass} ${appendClass} focus-ring`}
  on:click
>
  <slot />
</button>
