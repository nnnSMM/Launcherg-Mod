import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";
import { exampleExtensionPack } from "@/lib/extensionExample";
const mocks=vi.hoisted(()=>({mounts:[] as Array<()=>void|(()=>void)>,report:vi.fn()}));
vi.mock("svelte",async()=>({...await vi.importActual("svelte"),onMount:(callback:()=>void|(()=>void))=>{mocks.mounts.push(callback);}}));
vi.mock("svelte-spa-router",()=>({location:writable("/demo"),push:vi.fn()}));
vi.mock("@/store/sidebarCollectionElements",()=>{const store=writable([]);return {sidebarCollectionElements:{...store,loading:writable(false),error:writable(null),load:vi.fn(),refetch:vi.fn()}};});
vi.mock("@/store/theme",()=>({theme:writable("dark")}));
vi.mock("@/store/startProcessMap",()=>({launchGame:vi.fn()}));
vi.mock("@/lib/command",()=>({commandGetAllCollectionElementDailyPlayTimes:vi.fn(),commandUpdateElementLike:vi.fn(),commandUpdateElementPlayStatus:vi.fn()}));
vi.mock("@/store/customDesign",()=>({customDesign:{reportPreviewStatus:mocks.report}}));
vi.mock("@/lib/extensionNavigation",()=>({editExtension:vi.fn(),showStandardWorkspace:vi.fn()}));
vi.mock("@/lib/extensionNativeViews",async()=>{
  const actual=await vi.importActual<typeof import("@/lib/extensionNativeViews")>("@/lib/extensionNativeViews");
  return {...actual,createNativeViews:(extension:any,_mount:unknown,onError:(message:string)=>void)=>actual.createNativeViews(extension,async()=>({$destroy:vi.fn()}),onError)};
});
import ExtensionWorkspace from "./ExtensionWorkspace.svelte";
import { location } from "svelte-spa-router";
let component:ExtensionWorkspace|undefined, cleanup:(()=>void)|undefined;
afterEach(()=>{cleanup?.();cleanup=undefined;component?.$destroy();component=undefined;mocks.mounts.length=0;});
describe("Worker描画の画面移動との競合",()=>{
  it("前のルートから届く描画を破棄し、同じルートの不正部品は停止する",async()=>{
    (location as ReturnType<typeof writable<string>>).set("/demo");
    component=new ExtensionWorkspace({target:document.body,props:{extension:exampleExtensionPack.extension}});
    await tick();cleanup=mocks.mounts.shift()!() as ()=>void;
    const frame=document.querySelector("iframe")!, channel=JSON.parse(frame.srcdoc.match(/const channel = ("[^"]+")/)![1]);
    const send=(payload:unknown)=>window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,data:{channel,payload}}));
    send({type:"ready"});await tick();mocks.report.mockClear();
    (location as ReturnType<typeof writable<string>>).set("/stats");await tick();
    send({type:"view",route:"/demo",html:'<div data-native-view="library"></div>',css:""});await tick();
    expect(mocks.report).not.toHaveBeenCalled();expect(document.querySelector('[role="alert"]')).toBeNull();
    send({type:"view",route:"/stats",html:'<div data-native-view="stats"></div>',css:""});await tick();
    expect(mocks.report).not.toHaveBeenCalled();
    send({type:"view",route:"/stats",html:'<div data-native-view="library"></div>',css:""});await tick();
    expect(mocks.report).toHaveBeenCalledWith(exampleExtensionPack.extension,"failed");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("対応する種類");
  });
});
