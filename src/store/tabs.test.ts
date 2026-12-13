import { describe, it, expect, vi, beforeEach } from "vitest";
import {
    isValidTabType,
    deleteTab,
    tabs,
    selected,
    setDemoBuildForTest,
    syncSelectedToLocation,
    routeLoaded,
    initialize,
    openDesignSettingsTab,
    openSettingsTab,
    openStatsTab,
    openShortcutSettingsTab,
    reorderTabs,
} from "./tabs";
import { push, replace } from "svelte-spa-router";
import { get } from "svelte/store";

vi.mock("svelte-spa-router", () => ({
  push: vi.fn(),
  replace: vi.fn(),
}));

describe("tabs", () => {
    beforeEach(() => {
        localStorage.clear();
        tabs.set([]);
        selected.set(-1);
        vi.mocked(push).mockClear();
        vi.mocked(replace).mockClear();
        window.history.replaceState({}, "", "/");
    });

    it.each([
        ["/settings/play-status", openSettingsTab],
        ["/settings/shortcut", openShortcutSettingsTab],
        ["/stats", openStatsTab],
        ["/settings/design", openDesignSettingsTab],
    ])("%s はタブを作らず開き、作品とメモを保持する", async (path, open) => {
        const contentTabs = [
            {id:7,workId:7,type:"works" as const,title:"ゲーム",path:"/works/7",scrollTo:0},
            {id:8,workId:7,type:"memos" as const,title:"メモ",path:"/memos/7",scrollTo:0},
        ];
        tabs.set(contentTabs); selected.set(0);
        await open();
        expect(push).toHaveBeenLastCalledWith(path);
        expect(get(tabs)).toEqual(contentTabs); expect(get(selected)).toBe(-1);
        routeLoaded({detail:{location:path,querystring:""}} as any);
        expect(get(tabs)).toEqual(contentTabs); expect(get(selected)).toBe(-1);
        await open();
        expect(get(tabs)).toEqual(contentTabs); expect(replace).not.toHaveBeenCalled();
    });

    it("旧管理タブを除き、選択していた作品をIDで維持する。再実行でも変わらない", async () => {
        tabs.set([
            {id:-103,type:"settings",title:"AIデザイン",path:"/settings/design",scrollTo:0},
            {id:-102,type:"stats",title:"統計",path:"/stats",scrollTo:0},
            {id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7",scrollTo:0},
            {id:-101,type:"settings",title:"旧設定",path:"/settings/display",scrollTo:0},
            {id:8,workId:7,type:"memos",title:"メモ",path:"/memos/7",scrollTo:0},
        ]);
        selected.set(2);
        await initialize(); await initialize();
        expect(get(tabs).map(tab => tab.id)).toEqual([7,8]);
        expect(get(selected)).toBe(0);
        expect(JSON.parse(localStorage.getItem("tabs")!)).toEqual(get(tabs));
    });

    it("タブなし画面で並べ替えても非選択を維持し、最後の背景タブを閉じても移動しない", () => {
        tabs.set([
            {id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7",scrollTo:0},
            {id:8,workId:7,type:"memos",title:"メモ",path:"/memos/7",scrollTo:0},
        ]);
        routeLoaded({detail:{location:"/stats",querystring:""}} as any);
        reorderTabs(0,1); expect(get(selected)).toBe(-1);
        deleteTab(7); deleteTab(8);
        expect(get(tabs)).toEqual([]); expect(get(selected)).toBe(-1);
        expect(replace).not.toHaveBeenCalled();
    });

    it.each([false, true])("開発サーバーのBASE_URLでもビルド種別で最後のタブの復帰先を選ぶ（デモ=%s）", async demo => {
        vi.stubGlobal("__PUBLIC_DEMO_BUILD__", demo);
        vi.stubEnv("BASE_URL", "/");
        vi.resetModules();
        const store = await import("./tabs");
        store.tabs.set([{ id: 1, type: "works", scrollTo: 0, title: "Game", path: "/works/1" }]);
        store.selected.set(0); store.deleteTab(1);
        expect(replace).toHaveBeenCalledWith(demo ? "/demo" : "/");
    });

    describe("isValidTabType", () => {
        it("should return true for 'works'", () => {
            expect(isValidTabType("works")).toBe(true);
        });

        it("should return true for 'memos'", () => {
            expect(isValidTabType("memos")).toBe(true);
        });

        it("should return true for 'settings'", () => {
            expect(isValidTabType("settings")).toBe(true);
        });

        it("should return true for 'stats'", () => {
            expect(isValidTabType("stats")).toBe(true);
        });

        it("should return false for invalid type", () => {
            expect(isValidTabType("invalid")).toBe(false);
            expect(isValidTabType("")).toBe(false);
            expect(isValidTabType("work")).toBe(false);
            expect(isValidTabType("setting")).toBe(false);
        });
    });

    describe("deleteTab", () => {
        beforeEach(() => {
            tabs.set([
                { id: 1, type: "works", scrollTo: 0, title: "Game 1", path: "/works/1" },
                { id: 2, type: "works", scrollTo: 0, title: "Game 2", path: "/works/2" }
            ]);
            selected.set(1);
        });

        it("通常ビルド時：タブがすべて削除されると / に遷移する", () => {
            setDemoBuildForTest(false);
            
            deleteTab(2);
            expect(replace).toHaveBeenCalledWith("/works/1");
            
            vi.mocked(replace).mockClear();
            deleteTab(1);
            
            expect(replace).toHaveBeenCalledWith("/");
            expect(get(selected)).toBe(-1);
        });

        it("デモビルド時：タブがすべて削除されると /demo に遷移する", () => {
            setDemoBuildForTest(true);
            
            deleteTab(2);
            expect(replace).toHaveBeenCalledWith("/works/1");
            
            vi.mocked(replace).mockClear();
            deleteTab(1);
            
            expect(replace).toHaveBeenCalledWith("/demo");
            expect(get(selected)).toBe(-1);
        });
    });

    describe("syncSelectedToLocation", () => {
        it("should update the selected tab index from the current route", () => {
            tabs.set([
                { id: 1, type: "works", workId: 10, scrollTo: 0, title: "Game 10", path: "/works/10?gamename=Game%2010" },
                { id: 2, type: "memos", workId: 10, scrollTo: 0, title: "Memo - Game 10", path: "/memos/10?gamename=Game%2010" },
                { id: -101, type: "settings", scrollTo: 0, title: "ショートカット設定", path: "/settings/shortcut" },
                { id: -102, type: "stats", scrollTo: 0, title: "統計", path: "/stats" },
            ]);
            selected.set(0);

            syncSelectedToLocation("/memos/10");
            expect(get(selected)).toBe(1);

            syncSelectedToLocation("/settings/shortcut");
            expect(get(selected)).toBe(-1);

            syncSelectedToLocation("/stats");
            expect(get(selected)).toBe(-1);

            syncSelectedToLocation("/");
            expect(get(selected)).toBe(-1);
        });
    });

    describe("initialize", () => {
        it.each(["/", "/#/"])("ホーム %s の復元では同じURLに遷移しない", async url => {
            setDemoBuildForTest(false);
            window.history.replaceState({}, "", url);
            localStorage.setItem("last-path", "/");
            await initialize();
            expect(push).not.toHaveBeenCalled();
            expect(replace).not.toHaveBeenCalled();
        });

        it("PC起動では旧全画面設定を無視して通常のタブを復元する", async () => {
            setDemoBuildForTest(false);
            localStorage.setItem("big-picture-startup", "true");
            localStorage.setItem("last-path", "/works/7");
            await initialize();
            expect(push).toHaveBeenCalledWith("/works/7");
        });
        it("Moonlight起動指定では通常のタブより専用モードを優先する", async () => {
            setDemoBuildForTest(false);
            localStorage.setItem("last-path", "/works/7");
            await initialize(true);
            expect(push).toHaveBeenCalledWith("/big-picture");
            expect(localStorage.getItem("last-path")).toBe("/works/7");
        });
        it("削除済み discover 画面を復元せずホームに留まる", () => {
            setDemoBuildForTest(false);
            localStorage.setItem("last-path", "/discover/legacy");

            initialize();

            expect(localStorage.getItem("last-path")).toBeNull();
            expect(push).not.toHaveBeenCalled();
        });
    });

    describe("routeLoaded - 不明なルート", () => {
        it("ホームへ強制遷移せず、NotFound画面を表示できる状態を保つ", () => {
            routeLoaded({
                detail: {
                    location: "/unknown-page",
                    querystring: "",
                },
            } as any);

            expect(push).not.toHaveBeenCalled();
            expect(get(selected)).toBe(-1);
            expect(get(tabs)).toEqual([]);
        });
    });

    describe("routeLoaded - メモタブの自動挿入位置", () => {
        it("対応するゲームタブが存在する場合、そのゲームタブのすぐ右隣に新規メモタブを作成すること", () => {
            tabs.set([
                { id: 101, type: "settings", scrollTo: 0, title: "設定", path: "/settings/shortcut" },
                { id: 10, type: "works", workId: 10, scrollTo: 0, title: "Game 10", path: "/works/10?gamename=Game%2010" },
                { id: 20, type: "works", workId: 20, scrollTo: 0, title: "Game 20", path: "/works/20?gamename=Game%2020" },
            ]);
            selected.set(0);

            routeLoaded({
                detail: {
                    location: "/memos/10",
                    querystring: "gamename=Game%2010",
                },
            } as any);

            const currentTabs = get(tabs);
            expect(currentTabs.length).toBe(4);
            expect(currentTabs[2].type).toBe("memos");
            expect(currentTabs[2].workId).toBe(10);
            expect(get(selected)).toBe(2);
        });
    });
});

