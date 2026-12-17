import workspace from "@/components/UI/NativeWorkspace.svelte?svelte&raw&type=style";
import pulseWorkspace from "@/components/UI/PulseWorkspace.svelte?svelte&raw&type=style";
import pulseLibrary from "@/views/PulseLibrary.svelte?svelte&raw&type=style";
import shioriWorkspace from "@/components/UI/ShioriWorkspace.svelte?svelte&raw&type=style";
import shioriLibrary from "@/views/ShioriLibrary.svelte?svelte&raw&type=style";
import library from "@/views/RestoredLibrary.svelte?svelte&raw&type=style";
import player from "@/components/Home/SessionPlayer.svelte?svelte&raw&type=style";
import stats from "@/views/Stats.svelte?svelte&raw&type=style";
import journal from "@/components/Stats/PlayJournal.svelte?svelte&raw&type=style";
import bulk from "@/views/PlayStatusBulkEditor.svelte?svelte&raw&type=style";
import heatmap from "@/components/Work/PlayHeatmap.svelte?svelte&raw&type=style";
import studio from "@/views/DesignStudio.svelte?svelte&raw&type=style";
import sessionLibrary from "@/components/Home/SessionLibrary.svelte?svelte&raw&type=style";
import carousel from "@/components/Home/RecentlyPlayedScroller.svelte?svelte&raw&type=style";
import tab from "@/components/Tab/ATab.svelte?svelte&raw&type=style";
import tabList from "@/components/Tab/ATabList.svelte?svelte&raw&type=style";
import work from "@/components/Work/Work.svelte?svelte&raw&type=style";

// Critical presentation travels with the native view, independently of lazy
// document stylesheets. The raw compiler uses production scopes; HMR uses
// filename scopes, so match the scope on the host-owned component's root.
const styles = [
  [".shiori-workspace", shioriWorkspace], [".shiori-library", shioriLibrary],
  [".pulse-workspace", pulseWorkspace], [".pulse-library", pulseLibrary],
  [".desktop-layout", workspace], [".restored-home", library],
  [".session-player", player], [".stats-page", stats],
  [".play-journal", journal], [".bulk-editor", bulk],
  [".play-heatmap", heatmap],
  [".design-studio", studio], [".session-library", sessionLibrary],
  [".embla", carousel], [".tab-container", tab],
  [".tab-wrapper", tabList], [".work-detail-page", work],
] as const;

export function nativeComponentStyles(target: HTMLElement): string {
  return styles.flatMap(([selector, css]) => {
    const element = target.querySelector(selector);
    if (!element) return [];
    const scope = Array.from(element.classList).find(name => /^(?:svelte-|s-)[\w-]+$/.test(name));
    return [scope ? css.replace(/\.(?:svelte-|s-)[\w-]+/g, "." + scope) : css];
  }).join("\n");
}
