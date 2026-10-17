import { localStorageWritable } from "@/lib/utils";
import { derived, get } from "svelte/store";
import { effectiveCustomDesign } from "./customDesign";

const legacy = localStorageWritable("show-sidebar", true);
const index = localStorageWritable("index-show-sidebar", false);
const session = localStorageWritable("session-show-sidebar", false);
const pulse = localStorageWritable("pulse-show-sidebar", false);
const shiori = localStorageWritable("shiori-show-sidebar", false);
const layout = derived(effectiveCustomDesign, pack => pack?.extension.nativeLayout);
const visible = derived([layout, legacy, index, session, pulse, shiori], ([current, old, desk, queue, drawer, shelf]) => current === "shiori" ? shelf : current === "pulse" ? drawer : current === "index" ? desk : current === "session" ? queue : old);
const set = (value: boolean) => (get(layout) === "shiori" ? shiori : get(layout) === "pulse" ? pulse : get(layout) === "index" ? index : get(layout) === "session" ? session : legacy).set(value);
export const showSidebar = {subscribe:visible.subscribe, set, update:(updater:(value:boolean)=>boolean) => set(updater(get(visible)))};
