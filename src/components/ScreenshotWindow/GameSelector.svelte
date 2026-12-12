<script lang="ts">
    import { createEventDispatcher } from "svelte";
    import type { CollectionElement } from "@/lib/types";

    export let games: CollectionElement[] = [];
    export let selectedGameId: number | null;

    const dispatch = createEventDispatcher();
    let open = false;
    let searchQuery = "";

    $: normalizedSearchQuery = searchQuery.trim().toLowerCase();
    $: filteredGames = normalizedSearchQuery
        ? games.filter((g) =>
            g.gamename.toLowerCase().includes(normalizedSearchQuery),
        )
        : games;

    const select = (id: number | null) => {
        dispatch("select", id);
        open = false;
        searchQuery = "";
    };

    function clickOutside(node: Node) {
        const handleClick = (event: MouseEvent) => {
            if (
                node &&
                !node.contains(event.target as Node) &&
                !event.defaultPrevented
            ) {
                open = false;
            }
        };

        document.addEventListener("click", handleClick, true);

        return {
            destroy() {
                document.removeEventListener("click", handleClick, true);
            },
        };
    }

    $: gameNameById = new Map(games.map((g) => [g.id, g.gamename]));
    $: selectedGameName = selectedGameId !== null
        ? (gameNameById.get(selectedGameId) ?? "すべてのゲーム")
        : "すべてのゲーム";
</script>

<div class="screenshot-game-selector relative z-50" use:clickOutside>
    <button
        class="flex items-center space-x-2 px-3 py-2 rounded text-sm min-w-[200px] justify-between transition-colors border border-border-primary bg-bg-secondary hover:bg-bg-tertiary"
        aria-expanded={open}
        on:click|stopPropagation={() => (open = !open)}
    >
        <span class="truncate max-w-[180px] font-medium" style="color: rgb(var(--color-text-primary));"
            >{selectedGameName}</span
        >
        <span
            class="i-material-symbols-arrow-drop-down text-lg transition-transform {open
                ? 'rotate-180'
                : ''}"
            style="color: rgb(var(--color-text-tertiary));"
        />
    </button>

    {#if open}
        <div
            class="screenshot-game-menu absolute top-full left-0 mt-1 w-72 rounded-lg shadow-xl overflow-hidden flex flex-col max-h-[min(500px,80vh)] border"
            style="background-color: rgb(var(--color-bg-secondary)); border-color: var(--color-border-primary);"
        >
            <div
                class="p-2 border-b sticky top-0 z-10"
                style="background-color: rgb(var(--color-bg-secondary)); border-color: var(--color-border-primary);"
            >
                <input
                    type="text"
                    placeholder="ゲームを検索…"
                    aria-label="ゲームを検索"
                    bind:value={searchQuery}
                    class="w-full rounded px-3 py-1.5 text-sm focus:outline-none transition-colors border"
                    style="background-color: rgb(var(--color-bg-primary)); border-color: var(--color-border-primary); color: rgb(var(--color-text-primary));"
                />
            </div>

            <div class="overflow-y-auto flex-1 p-1">
                <button
                    class="game-option w-full text-left px-3 py-2 rounded text-sm transition-colors flex items-center mb-1 {selectedGameId === null
                        ? 'game-option-selected'
                        : ''}"
                    on:click={() => select(null)}
                >
                    <span class="i-material-symbols-apps mr-2" />
                    すべてのゲーム
                </button>

                {#if filteredGames.length === 0}
                    <div
                        class="p-4 text-center text-sm"
                        style="color: rgb(var(--color-text-tertiary));"
                    >
                        ゲームが見つかりません
                    </div>
                {/if}

                {#each filteredGames as game}
                    <button
                        class="game-option w-full text-left px-3 py-2 rounded text-sm transition-colors truncate {selectedGameId === game.id
                            ? 'game-option-selected'
                            : ''}"
                        on:click={() => select(game.id)}
                        title={game.gamename}
                    >
                        {game.gamename}
                    </button>
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .game-option {
        background-color: transparent;
        color: rgb(var(--color-text-primary));
    }

    .game-option:hover {
        background-color: rgb(var(--color-bg-tertiary));
    }

    .game-option-selected {
        background-color: var(--selection);
        color: var(--highlight);
        font-weight: bold;
    }
</style>
