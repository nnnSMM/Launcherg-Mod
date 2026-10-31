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

    it("AIデザインは通常の設定タブとして再利用し、直接遷移でも重複しない", async () => {
        setDemoBuildForTest(false);
        await openDesignSettingsTab();
        expect(get(tabs)).toEqual([{ id: -103, type: "settings", scrollTo: 0, title: "デザイン", path: "/settings/design" }]);
        expect(push).toHaveBeenCalledWith("/settings/design");
        routeLoaded({ detail: { location: "/settings/design", querystring: "" } } as any);
        expect(get(tabs)).toHaveLength(1);
        vi.mocked(push).mockClear();
        syncSelectedToLocation("/"); expect(get(selected)).toBe(-1);
        await openDesignSettingsTab();
        expect(push).toHaveBeenCalledWith("/settings/design");
        expect(replace).not.toHaveBeenCalledWith("/settings/design");
        expect(get(selected)).toBe(0);
        deleteTab(-103);
        expect(get(tabs)).toHaveLength(0); expect(replace).toHaveBeenLastCalledWith("/");
        routeLoaded({ detail: { location: "/settings/design", querystring: "" } } as any);
        expect(get(selected)).toBe(0); expect(get(tabs)).toHaveLength(1);
    });

    it("保存済みの旧タブ名をデザインに更新し、他のタブを維持する", async () => {
        setDemoBuildForTest(false);
        tabs.set([{id:-103,type:"settings",title:"AIデザイン",path:"/settings/design",scrollTo:0},{id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7",scrollTo:0}]);
        await initialize();
        expect(get(tabs).map(tab => tab.title)).toEqual(["デザイン", "ゲーム"]);
    });

    it("既存の他の固定タブは従来どおり履歴を置き換える", async () => {
        const { openShortcutSettingsTab } = await import("./tabs");
        await openShortcutSettingsTab();
        vi.mocked(push).mockClear();
        vi.mocked(replace).mockClear();

        await openShortcutSettingsTab();

        expect(replace).toHaveBeenCalledWith("/settings/shortcut");
        expect(push).not.toHaveBeenCalled();
        expect(get(tabs)).toHaveLength(1);
    });

    it("AIデザインを並べ替えた後も同じタブを選択し、閉じると隣のゲームに戻る", async () => {
        setDemoBuildForTest(false);
        tabs.set([
            {id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7?gamename=title",scrollTo:0},
            {id:-102,type:"stats",title:"統計",path:"/stats",scrollTo:0},
        ]);
        selected.set(1);
        await openDesignSettingsTab();
        routeLoaded({detail:{location:"/settings/design",querystring:""}} as any);
        reorderTabs(2,1);
        expect(get(tabs).map(tab=>tab.id)).toEqual([7,-103,-102]);
        expect(get(tabs)[get(selected)].path).toBe("/settings/design");
        vi.mocked(push).mockClear();vi.mocked(replace).mockClear();
        deleteTab(-103);
        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledWith("/works/7?gamename=title");
        syncSelectedToLocation("/works/7");
        expect(get(selected)).toBe(0);
        expect(push).not.toHaveBeenCalled();
    });

    it("ホームに戻ってもタブ一覧を保持し、非選択のAIデザインを閉じても表示中の作品から遷移しない", async () => {
        setDemoBuildForTest(false);
        tabs.set([
            {id:-103,type:"settings",title:"AIデザイン",path:"/settings/design",scrollTo:0},
            {id:7,workId:7,type:"works",title:"ゲーム",path:"/works/7",scrollTo:0},
        ]);
        selected.set(0);
        routeLoaded({detail:{location:"/",querystring:""}} as any);
        expect(get(selected)).toBe(-1);expect(get(tabs)).toHaveLength(2);
        syncSelectedToLocation("/works/7");
        expect(get(selected)).toBe(1);
        deleteTab(-103);
        expect(get(selected)).toBe(0);
        expect(get(tabs)[0].workId).toBe(7);
        expect(replace).not.toHaveBeenCalled();expect(push).not.toHaveBeenCalled();
        expect(JSON.parse(localStorage.getItem("tabs")!)).toEqual(get(tabs));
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
            expect(get(selected)).toBe(2);

            syncSelectedToLocation("/stats");
            expect(get(selected)).toBe(3);

            syncSelectedToLocation("/");
            expect(get(selected)).toBe(-1);
        });
    });

    describe("initialize", () => {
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

    describe("routeLoaded - 統計タブ", () => {
        it("統計ページを固定タブとして作成すること", () => {
            routeLoaded({
                detail: {
                    location: "/stats",
                    querystring: "",
                },
            } as any);

            const currentTabs = get(tabs);
            expect(currentTabs).toEqual([
                { id: -102, type: "stats", scrollTo: 0, title: "統計", path: "/stats" },
            ]);
            expect(get(selected)).toBe(0);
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

