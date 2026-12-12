<script context="module" lang="ts">
  // 20 px canvas. The triangle is offset toward the tip for optical centering.
  const paths = {
    library: "M3 3.5h3v13H3zM9 3.5v13M12 4.5l3-.8 3 12-3 .8z",
    history: "M3 16.5h14M4.5 13V9m5.5 4V3m5.5 10V6",
    edit: "m2.5 5 1.7 1.7L7.5 3.4M10.5 5.5H17m-14.5 8 1.7 1.7 3.3-3.3m3 1.6H17",
    grid: "M3 3h5.3v5.3H3zM11.7 3H17v5.3h-5.3zM3 11.7h5.3V17H3zM11.7 11.7H17V17h-5.3z",
    list: "M3 4.5h1M7.5 4.5H17M3 10h1m3.5 0H17M3 15.5h1m3.5 0H17",
    sort: "M3 5h14M3 10h10M3 15h6",
    filter: "M3 6h3m4 0h7M3 14h7m4 0h3M10 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0m4 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
    favorite: "M10 17C8.4 15.6 2 11.7 2 7.3 2 3 7 1.5 10 5.3 13 1.5 18 3 18 7.3 18 11.7 11.6 15.6 10 17Z",
    play: "M6 4.6Q6 3.3 7.2 4L16 9.3Q17.1 10 16 10.7L7.2 16Q6 16.7 6 15.4Z",
    down: "m5.5 8 4.5 4.5L14.5 8",
    next: "m8 5 5 5-5 5",
    previous: "m12 5-5 5 5 5",
    search: "M14.5 8.5a6 6 0 1 1-12 0 6 6 0 1 1 12 0M13 13l4.5 4.5",
    close: "m5 5 10 10M5 15 15 5",
    check: "m3.5 10 4.3 4.3L16.6 5.5",
    ascending: "M10 16V4m-5 5 5-5 5 5",
    descending: "M10 4v12m-5-5 5 5 5-5",
  };
</script>

<script lang="ts">
  export let name: keyof typeof paths;
  export let size = 18;
  export let filled = false;
</script>

<svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false"
  fill={filled || name === "play" ? "currentColor" : "none"}
  stroke="currentColor" stroke-width={name === "play" ? 0 : 1.65}
  stroke-linecap="round" stroke-linejoin="round">
  <path d={paths[name]} />
</svg>

<style>
  svg { display: block; flex: none; pointer-events: none; }
</style>
