<script context="module" lang="ts">
  // 20 px canvas. The triangle is offset toward the tip for optical centering.
  const paths = {
    library: "M3 3.5h3v13H3zM9 3.5v13M12 4.5l3-.8 3 12-3 .8z",
    history: "M3 16.5h14",
    calendar: "M4 4h12q1.5 0 1.5 1.5V16q0 1.5-1.5 1.5H4q-1.5 0-1.5-1.5V5.5Q2.5 4 4 4ZM6 2v4m8-4v4M2.5 8.5h15M6 12h.1M10 12h.1M14 12h.1M6 15h.1M10 15h.1",
    image: "M4 3h12q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM2.5 14l4.2-4.2 3.6 3.6 2.6-2.6 4.6 4.6M14 7a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 1 1 2.4 0",
    upload: "M10 12V2.5L6 6.5m4-4 4 4M3 12v3.5Q3 17 4.5 17h11q1.5 0 1.5-1.5V12",
    trash: "M3 5.5h14M7 5V3.5q0-1 1-1h4q1 0 1 1V5M5 5.5l.75 10.75Q5.9 17.5 7 17.5h6q1.1 0 1.25-1.25L15 5.5M8.5 9v5m3-5v5",
    note: "M12 17.5H5q-2 0-2-2v-11q0-2 2-2h10q2 0 2 2V12l-5 5.5Zm0 0V14q0-2 2-2h3M6.5 7h7m-7 3.5h3.5",
    pencil: "M3.5 13.2 13.8 2.9q.9-.9 1.8 0l1.5 1.5q.9.9 0 1.8L6.8 16.5 2.5 17.5l1-4.3ZM12 4.7l3.3 3.3",
    settings: "M3 6h3m4 0h7M3 14h7m4 0h3M10 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M14 14a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    keyboard: "M3.5 4.5h13q2 0 2 2v7q0 2-2 2h-13q-2 0-2-2v-7q0-2 2-2ZM5 8h.1M8.3 8h.1M11.6 8h.1M14.9 8h.1M5 11.8h.1M8 11.8h4M14.9 11.8h.1",
    help: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM7.6 7.5c.55-2.7 5.05-2.45 4.95.45-.06 1.95-2.55 1.8-2.55 3.65M10 14.4h.01",
    external: "M5 15 15 5M6 5h9v9",
    update: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM10 13.75v-7.5m-3.25 3.3L10 6.25l3.25 3.3",
    add: "M3.75 10h12.5M10 3.75v12.5",
    sidebarClose: "M3.5 3.25h13q1.75 0 1.75 1.75v10q0 1.75-1.75 1.75h-13q-1.75 0-1.75-1.75V5q0-1.75 1.75-1.75ZM7 3.25v13.5m6.75-9.25L11.25 10l2.5 2.5",
    sidebarOpen: "M3.5 3.25h13q1.75 0 1.75 1.75v10q0 1.75-1.75 1.75h-13q-1.75 0-1.75-1.75V5q0-1.75 1.75-1.75ZM7 3.25v13.5m4.25-9.25 2.5 2.5-2.5 2.5",
    back: "M16.75 10H3.25m6-6-6 6 6 6",
    sun: "M13.6 10a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 1 1 7.2 0ZM10 1.5V3m0 14v1.5M1.5 10H3m14 0h1.5M4 4l1 1m10 10 1 1M4 16l1-1M15 5l1-1",
    moon: "M17.5 12.4A7.8 7.8 0 0 1 7.6 2.5a7.8 7.8 0 1 0 9.9 9.9Z",
    controller: "M7 5h6q3.5 0 4.3 3.6l1.1 5.1c.45 2.15-1.85 3.1-3.2 1.7l-2.6-2.8H7.4l-2.6 2.8c-1.35 1.4-3.65.45-3.2-1.7l1.1-5.1Q3.5 5 7 5ZM6.3 7.4v3.2M4.7 9h3.2m4.2.9h.1m1.9-2h.1",
    expand: "M3 7V3h4m6 0h4v4m0 6v4h-4m-6 0H3v-4",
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
  {#if name === "history"}
    <path d="M4.5 13V9m5.5 4V3m5.5 10V6" stroke-width="2.25" />
  {/if}
</svg>

<style>
  svg { display: block; flex: none; pointer-events: none; }
</style>
