import { beforeEach, expect, test, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

vi.mock("../js/maa.js", () => ({
    fetchAssignmentsDelta: vi.fn(),
    fetchAssignmentsSnapshot: vi.fn(),
}));
vi.mock("../js/skland.js", async (importOriginal) => ({
    ...await importOriginal(),
    fetchBindingList: vi.fn(),
    getSklandOperatorData: vi.fn(),
    parseCredential: vi.fn(),
}));

import {
    buildMaaTrainingPlan,
    COPY_RESET_DELAY_MS,
    csvEscape,
    downloadFile,
    initApp,
    normalizeImportedOperators,
    SKLAND_CREDENTIAL_KEY,
    YITULIU_TOKEN_KEY,
} from "../js/app.js";
import { INTRO_REMIND_DAYS, SKLAND_COMMAND } from "../js/config.js";
import { fetchAssignmentsDelta, fetchAssignmentsSnapshot } from "../js/maa.js";
import { LAST_VISIT_KEY } from "../js/notice.js";
import { fetchBindingList, getSklandOperatorData, parseCredential } from "../js/skland.js";
import realOperatorMeta from "../data/operator_meta.json";
import playerInfo from "./fixtures/skland-player-info.json";
import yituliuInfo from "./fixtures/yituliu-operator-info.json";

const operatorMeta = {
    nameToCharId: { 阿米娅: "char_002_amiya", 陈: "char_chen", 凯尔希: "char_003_kalts", "Lancet-2": "char_285_medic2", 芬: "char_123_fang" },
    operators: {
        char_002_amiya: { name: "阿米娅", rarity: 5, profession: "CASTER", skills: [] },
        char_chen: { name: "陈", rarity: 6, profession: "WARRIOR", skills: [] },
        char_003_kalts: { name: "凯尔希", rarity: 6, profession: "MEDIC", skills: [] },
        char_285_medic2: { name: "Lancet-2", rarity: 1, profession: "MEDIC", skills: [] },
        char_123_fang: { name: "芬", rarity: 3, profession: "PIONEER", skills: [] },
    },
};

// 养成成本数据（仅构造分析所需最小结构）
const costCharacterTable = {
    char_002_amiya: {
        name: "阿米娅",
        rarity: 5,
        elite: [{}, { 30014: 4 }, { 30034: 3 }],
        allSkill: [{ 3301: 4 }, { 3301: 4 }, { 3302: 4 }, { 3302: 4 }, { 3302: 4 }, { 3303: 4 }],
        skills: [
            { skillId: "s1", skillLevelUpCost: [] },
            { skillId: "s2", skillLevelUpCost: [[{ id: "3303", count: 5 }]] },
            { skillId: "s3", skillLevelUpCost: [] },
        ],
        equip: [{ typeName2: "X", itemCost: [{ 4001: 10000 }] }],
    },
    // 3星干员：有精一无精二
    char_low: {
        name: "泡普卡",
        rarity: 3,
        elite: [{}, { 30014: 2 }],
        allSkill: [],
        skills: [],
        equip: [],
    },
    // 另一名3星干员：用于同分（同 score）排序按名比较
    char_low2: {
        name: "月见夜",
        rarity: 3,
        elite: [{}, { 30014: 2 }],
        allSkill: [],
        skills: [],
        equip: [],
    },
    // 6星干员：导出培养计划用例经真实分析流程取得成本数据，行首复选框可用才会被导出
    char_003_kalts: {
        name: "凯尔希",
        rarity: 6,
        elite: [],
        allSkill: [],
        skills: [],
        equip: [],
    },
};
const itemInfo = [{ itemId: "30014", itemName: "全新装置", rarity: 4 }];
// 等级成本表：每级经验与龙门币均为 500，长度足够精二阶段使用
const levelCostTable = {
    elite0: Array.from({ length: 50 }, () => ({ exp: 500, gold: 500 })),
    elite1: Array.from({ length: 80 }, () => ({ exp: 500, gold: 500 })),
    elite2: Array.from({ length: 90 }, () => ({ exp: 500, gold: 500 })),
};

const makeFetchImpl = ({ serveCost = false, yituliu = null } = {}) => vi.fn((url) => {
    if (url.includes("operator_meta")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(operatorMeta) });
    }
    if (yituliu && url.includes("open-api/operator/info")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(yituliu) });
    }
    if (serveCost && url.includes("character_table")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(costCharacterTable) });
    }
    if (serveCost && url.includes("item_info")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(itemInfo) });
    }
    if (serveCost && url.includes("level_cost")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(levelCostTable) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
});

// 建立一个已分析、含成本数据的应用：作业要求阿米娅精二90级，形成缺口；
// 经真实导入流程（handleImport）完成分析与渲染
const setupAnalyzedApp = async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    app.state.assignments = [{
        id: 1,
        uploadTime: new Date().toISOString(),
        required: [{ name: "阿米娅", skill: 1, requirements: { elite: 2, level: 90 } }],
        groups: [],
    }];
    app.elements.importInput.value = JSON.stringify([
        { charId: "char_002_amiya", name: "阿米娅", elite: 0, level: 1, skill1: 1, skill2: 1, skill3: 1 },
    ]);
    app.handleImport();
    return app;
};

const buildDom = () => {
    document.body.innerHTML = [
        "<span id=\"status\"></span>",
        "<span id=\"page-uploader-name\">萨拉托加</span>",
        "<span id=\"intro-uploader-name\">萨拉托加</span>",
        "<div id=\"error\" class=\"error is-hidden\"></div>",
        "<div id=\"summary\"></div>",
        "<div id=\"material-detail\"></div>",
        "<h2 id=\"material-title\"></h2>",
        "<div id=\"material-filters\"></div>",
        "<button id=\"material-select-all\"></button>",
        "<button id=\"material-clear\"></button>",
        "<div id=\"training-table\"></div>",
        "<h2 id=\"training-title\"></h2>",
        "<button id=\"refresh-button\"></button>",
        "<form id=\"skland-form\"><input id=\"cred-input\" type=\"password\"></form>",
        "<code id=\"skland-command\"></code>",
        "<button id=\"copy-command-button\"></button>",
        "<div id=\"binding-list\"></div>",
        "<form id=\"yituliu-form\"><input id=\"yituliu-token-input\" type=\"password\"></form>",
        "<button id=\"import-button\"></button>",
        "<textarea id=\"import-input\"></textarea>",
        "<button id=\"upload-file-button\"></button>",
        "<input id=\"import-file-input\" type=\"file\">",
        "<button id=\"export-json-button\"></button>",
        "<button id=\"export-csv-button\"></button>",
        "<button id=\"export-plan-button\"></button>",
        "<button id=\"sample-button\"></button>",
        "<input id=\"filter-input\" type=\"search\">",
        "<input id=\"only-pending-input\" type=\"checkbox\">",
        "<input id=\"only-missing-input\" type=\"checkbox\">",
        "<input id=\"require-module-input\" type=\"checkbox\">",
        "<input id=\"recent-toggle\" type=\"checkbox\">",
        "<input id=\"standard-toggle\" type=\"checkbox\">",
        "<dialog id=\"intro-dialog\"></dialog>",
        "<button id=\"intro-close-button\"></button>",
        "<dialog id=\"plan-copy-dialog\"><textarea id=\"plan-copy-textarea\" readonly></textarea><button id=\"plan-copy-close-button\"></button></dialog>",
        "<dialog id=\"plan-done-dialog\"><p id=\"plan-done-message\"></p><button id=\"plan-done-close-button\"></button></dialog>",
    ].join("");
};

beforeEach(() => {
    vi.resetAllMocks();
    // 复位 URL：uploaderId 用例通过 replaceState 注入查询串，不得泄漏到其他用例
    history.replaceState(null, "", "/");
    // initApp 默认走「快照 + 增量」加载路径，这里给两个 mock 兜底实现；个别用例自行覆盖
    fetchAssignmentsSnapshot.mockResolvedValue({ total: 0, assignments: [], generatedAt: "2024-01-01T00:00:00Z" });
    fetchAssignmentsDelta.mockResolvedValue({ total: 0, assignments: [] });
    localStorage.clear();
    buildDom();
});

test("initApp merges live delta onto snapshot base", async () => {
    fetchAssignmentsSnapshot.mockResolvedValue({
        total: 1,
        assignments: [{ id: 1, uploadTime: "2024-01-01T00:00:00Z", required: [], groups: [] }],
        generatedAt: "2024-01-01T00:00:00Z",
    });
    fetchAssignmentsDelta.mockImplementation((_fetchImpl, { knownMaxId }) => {
        expect(knownMaxId).toBe(1);
        return Promise.resolve({
            total: 2,
            assignments: [
                { id: 3, uploadTime: "2024-01-03T00:00:00Z", required: [], groups: [] },
                { id: 2, uploadTime: "2024-01-02T00:00:00Z", required: [], groups: [] },
            ],
        });
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.operatorMeta).toEqual(operatorMeta);
    // 增量前插基线，整体保持 id 降序
    expect(app.state.assignments.map((item) => item.id)).toEqual([3, 2, 1]);
    expect(app.state.assignmentSource).toBe("live");
});

test("initApp degrades to full pull when snapshot fails", async () => {
    fetchAssignmentsSnapshot.mockRejectedValue(new Error("snapshot down"));
    fetchAssignmentsDelta.mockImplementation((_fetchImpl, { knownMaxId, onProgress }) => {
        // 无基线时不得携带截断 id，等价于旧的全量翻页
        expect(knownMaxId).toBeUndefined();
        onProgress({ page: 1, total: 1, hasNext: false });
        return Promise.resolve({ total: 1, assignments: [{ id: 9, uploadTime: "2024-01-09T00:00:00Z", required: [], groups: [] }] });
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.assignments.map((item) => item.id)).toEqual([9]);
    expect(app.state.assignmentSource).toBe("live");
    // 全量兜底成功后清掉快照失败提示
    expect(app.state.error).toBe("");
});

test("initApp falls back to snapshot when delta fails", async () => {
    fetchAssignmentsDelta.mockRejectedValue(new Error("network down"));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.assignmentSource).toBe("snapshot");
});

test("initApp surfaces fatal load error", async () => {
    fetchAssignmentsSnapshot.mockRejectedValue(new Error("snapshot down"));
    fetchAssignmentsDelta.mockRejectedValue(new Error("network down"));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.status).toBe("加载失败");
    expect(app.state.error).toContain("network down");
});

test("initApp surfaces static data request failure", async () => {
    const fetchImpl = vi.fn((_url) => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }));
    const app = await initApp({ fetchImpl });
    expect(app.state.status).toBe("加载失败");
    expect(app.state.error).toContain("请求失败");
});

test("initApp invokes live progress callback", async () => {
    // 快照有基线（id=1）时进度文案走「已新增」一支
    fetchAssignmentsSnapshot.mockResolvedValue({
        total: 1,
        assignments: [{ id: 1, uploadTime: "2024-01-01T00:00:00Z", required: [], groups: [] }],
        generatedAt: "2024-01-01T00:00:00Z",
    });
    fetchAssignmentsDelta.mockImplementation((_fetchImpl, { onProgress }) => {
        onProgress({ page: 1, total: 2, hasNext: false });
        return Promise.resolve({
            total: 2,
            assignments: [
                { id: 2, uploadTime: "2024-01-02T00:00:00Z", required: [], groups: [] },
                { id: 1, uploadTime: "2024-01-01T00:00:00Z", required: [], groups: [] },
            ],
        });
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.status).toContain("已加载 3 份作业");
});

test("initApp replaces the author when the url names a custom uploader", async () => {
    history.replaceState(null, "", "/?uploaderId=123");
    fetchAssignmentsDelta.mockResolvedValue({
        total: 1,
        uploaderName: "另位作者",
        assignments: [{ id: 10, uploadTime: "2024-02-01T00:00:00Z", required: [], groups: [] }],
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    // 替换语义：快照是默认作者的数据，自定义作者不得读取或混入
    expect(fetchAssignmentsSnapshot).not.toHaveBeenCalled();
    const [, deltaOptions] = fetchAssignmentsDelta.mock.calls[0];
    expect(deltaOptions).toMatchObject({ uploaderId: "123" });
    expect(deltaOptions.knownMaxId).toBeUndefined();
    expect(app.state.assignments.map((item) => item.id)).toEqual([10]);
    expect(app.state.assignmentSource).toBe("live");
});

test("initApp backfills the custom uploader name into the header and title", async () => {
    history.replaceState(null, "", "/?uploaderId=123");
    fetchAssignmentsDelta.mockResolvedValue({
        total: 1,
        uploaderName: "另位作者",
        assignments: [{ id: 10, uploadTime: "2024-02-01T00:00:00Z", required: [], groups: [] }],
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.uploaderName).toBe("另位作者");
    expect(app.elements.pageUploaderName.textContent).toBe("另位作者");
    expect(app.elements.introUploaderName.textContent).toBe("另位作者");
    expect(document.title).toBe("另位作者作业练度分析与培养清单");
    expect(app.state.status).toContain("另位作者（123）");
    expect(app.state.error).toBe("");
});

test("initApp reports an unknown custom uploader and shows the id in the header", async () => {
    history.replaceState(null, "", "/?uploaderId=999");
    // beforeEach 的 delta 兜底 mock 返回 0 份作业且无作者名
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.assignments).toEqual([]);
    expect(app.state.error).toContain("999");
    // 拿不到名字时锚点显示 id——占位符「萨拉托加」此时是错误信息，不能保留
    expect(app.elements.pageUploaderName.textContent).toBe("999");
    expect(app.elements.introUploaderName.textContent).toBe("999");
});

test("initApp falls back to the default uploader for an invalid url param", async () => {
    history.replaceState(null, "", "/?uploaderId=abc");
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.uploaderId).toBe("7661");
    expect(fetchAssignmentsSnapshot).toHaveBeenCalled();
    expect(app.state.error).toContain("uploaderId 参数无效");
});

test("initApp treats the default uploader id param as the default path", async () => {
    history.replaceState(null, "", "/?uploaderId=7661");
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.uploaderId).toBe("7661");
    expect(fetchAssignmentsSnapshot).toHaveBeenCalled();
    expect(app.state.error).toBe("");
});

test("initApp backfills the default uploader name from the live delta", async () => {
    // 改名守护用例：快照已最新（0 条新作业），默认作者的新名字仍来自增量响应
    fetchAssignmentsSnapshot.mockResolvedValue({
        total: 1,
        uploader: "萨拉托加",
        assignments: [{ id: 1, uploadTime: "2024-01-01T00:00:00Z", required: [], groups: [] }],
        generatedAt: "2024-01-01T00:00:00Z",
    });
    fetchAssignmentsDelta.mockResolvedValue({ total: 0, assignments: [], uploaderName: "改名后的名字" });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.uploaderName).toBe("改名后的名字");
    expect(app.elements.pageUploaderName.textContent).toBe("改名后的名字");
    expect(document.title).toBe("改名后的名字作业练度分析与培养清单");
    expect(app.state.error).toBe("");
});

test("refreshAssignments(false) backfills the uploader name from the snapshot", async () => {
    // 纯快照模式没有实时响应，作者名来自快照顶层字段（GHA 生成快照时一并抓取）
    fetchAssignmentsSnapshot.mockResolvedValue({
        total: 1,
        uploader: "快照作者",
        assignments: [{ id: 1, uploadTime: "2024-01-01T00:00:00Z", required: [], groups: [] }],
        generatedAt: "2024-01-01T00:00:00Z",
    });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    await app.refreshAssignments(false);
    expect(app.state.assignmentSource).toBe("snapshot");
    expect(app.state.uploaderName).toBe("快照作者");
    expect(app.elements.introUploaderName.textContent).toBe("快照作者");
    expect(document.title).toBe("快照作者作业练度分析与培养清单");
    // 第二次刷新走纯快照路径，增量调用次数不得增加
    expect(fetchAssignmentsDelta).toHaveBeenCalledTimes(1);
});

test("initApp rejects when a required element is missing", async () => {
    document.getElementById("summary").remove();
    await expect(initApp({ fetchImpl: makeFetchImpl() })).rejects.toThrow("missing element #summary");
});

test("normalizeImportedOperators accepts array and wrapped operators", () => {
    const item = { name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10, maxModuleLevel: 1 };
    const fromArray = normalizeImportedOperators([item], operatorMeta);
    expect(fromArray[0]).toMatchObject({ charId: "char_002_amiya", name: "阿米娅", elite: 2 });
    const wrapped = normalizeImportedOperators({ operators: [item] }, operatorMeta);
    expect(wrapped[0].name).toBe("阿米娅");
    const withModules = normalizeImportedOperators([{ ...item, modules: [{ id: "m1", name: "模组甲", level: 2 }] }], operatorMeta);
    expect(withModules[0].modules).toEqual([{ id: "m1", name: "模组甲", level: 2 }]);
    expect(() => normalizeImportedOperators({ bad: true }, operatorMeta)).toThrow("导入数据应为数组");
});

test("normalizeImportedOperators reads nested user of exported result rows", () => {
    const row = {
        name: "阿斯卡纶",
        user: {
            charId: "char_4132_ascln",
            name: "阿斯卡纶",
            rarity: 6,
            profession: "SPECIAL",
            elite: 2,
            level: 90,
            skill1: 10,
            skill2: 7,
            skill3: 7,
            modules: [{ id: "uniequip_001_ascln", name: "", level: 1, locked: false }],
            maxModuleLevel: 0,
        },
        score: 16540,
        totalGap: 135,
    };
    const result = normalizeImportedOperators([row], operatorMeta);
    expect(result[0]).toMatchObject({
        charId: "char_4132_ascln",
        name: "阿斯卡纶",
        elite: 2,
        level: 90,
        skill1: 10,
        skill2: 7,
        skill3: 7,
    });
    expect(result[0].modules).toEqual(row.user.modules);
});

test("normalizeImportedOperators accepts raw Skland player/info payload", () => {
    const raw = {
        code: 0,
        message: "OK",
        data: {
            chars: [
                {
                    charId: "char_002_amiya",
                    evolvePhase: 2,
                    level: 60,
                    mainSkillLvl: 7,
                    skills: [
                        { id: "s1", specializeLevel: 0 },
                        { id: "s2", specializeLevel: 3 },
                        { id: "s3", specializeLevel: 2 },
                    ],
                    equip: [
                        { id: "m1", level: 1, locked: false },
                        { id: "m2", level: 3, locked: true },
                    ],
                },
            ],
        },
    };
    const rows = normalizeImportedOperators(raw, operatorMeta);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
        charId: "char_002_amiya",
        name: "阿米娅",
        elite: 2,
        level: 60,
        skill1: 7,
        skill2: 10,
        skill3: 9,
        maxModuleLevel: 1,
    });
});

test("normalizeImportedOperators accepts data.operators and bare chars wrappers", () => {
    const item = { name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10, maxModuleLevel: 1 };
    const viaData = normalizeImportedOperators({ data: { operators: [item] } }, operatorMeta);
    expect(viaData[0].name).toBe("阿米娅");
    const rawChars = [
        {
            charId: "char_002_amiya",
            evolvePhase: 1,
            level: 40,
            mainSkillLvl: 5,
            skills: [{ id: "s1", specializeLevel: 1 }],
            equip: [],
        },
    ];
    const viaChars = normalizeImportedOperators({ chars: rawChars }, operatorMeta);
    expect(viaChars[0]).toMatchObject({ charId: "char_002_amiya", name: "阿米娅", elite: 1, level: 40, skill1: 6, maxModuleLevel: 0 });
});

test("normalizeImportedOperators imports the fixture player/info payload", () => {
    const rows = normalizeImportedOperators(playerInfo, realOperatorMeta);
    expect(rows).toHaveLength(playerInfo.data.chars.length);
    const amiya = rows.find((row) => row.charId === "char_002_amiya");
    // 证章不算模组，阿米娅的 Y 型未解锁 -> maxModuleLevel 0
    expect(amiya).toMatchObject({ name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 7, skill3: 7, maxModuleLevel: 0 });
    const kalts = rows.find((row) => row.charId === "char_003_kalts");
    expect(kalts).toMatchObject({ name: "凯尔希", skill3: 10, maxModuleLevel: 3 });
    const svash2 = rows.find((row) => row.charId === "char_1045_svash2");
    expect(svash2.maxModuleLevel).toBe(0);
    // 模组名用 typeName2：证章为空、Y 型为 "Y"（含未解锁）
    expect(amiya.modules).toContainEqual({ id: "uniequip_001_amiya", name: "", level: 1, locked: false });
    expect(amiya.modules).toContainEqual({ id: "uniequip_002_amiya", name: "Y", level: 1, locked: true });
});

test("normalizeImportedOperators accepts raw yituliu open-api payload", () => {
    // 一图流响应与森空岛共享 evolvePhase/potentialRank 键，靠 mainSkillLevel/equips 区分并优先进一图流分支
    const rows = normalizeImportedOperators(yituliuInfo, operatorMeta, { uniequip_002_kalts: { typeName2: "X" } });
    expect(rows).toHaveLength(3);
    const kalts = rows.find((row) => row.charId === "char_003_kalts");
    expect(kalts).toMatchObject({ name: "凯尔希", skill3: 10 });
    // 模组名查 equipmentInfo 补齐，查不到留空
    expect(kalts.modules.map((module) => module.name)).toEqual(["X", "", ""]);
    expect(rows.find((row) => row.charId === "char_002_amiya").skill2).toBe(7);
});

test("normalizeImportedOperators fills every missing field", () => {
    const rows = normalizeImportedOperators([{ charId: "", name: "", rarity: 0, profession: "", elite: 0, level: 0, skill1: 0, skill2: 0, skill3: 0, maxModuleLevel: 0 }], operatorMeta);
    expect(rows[0]).toMatchObject({ charId: "", name: "", rarity: 0, profession: "", elite: 0, level: 0, skill1: 0, skill2: 0, skill3: 0, maxModuleLevel: 0 });
});

test("csvEscape quotes values with comma quote or newline", () => {
    expect(csvEscape("abc")).toBe("abc");
    expect(csvEscape("a,b")).toBe("\"a,b\"");
    expect(csvEscape("a\"b")).toBe("\"a\"\"b\"");
    expect(csvEscape("a\nb")).toBe("\"a\nb\"");
    expect(csvEscape(undefined)).toBe("");
});

test("downloadFile creates and clicks a blob link", () => {
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    const click = vi.fn();
    const originalCreate = document.createElement.bind(document);
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal("Blob", class Blob {
        constructor(parts, options) {
            this.parts = parts;
            this.options = options;
        }
    });
    const createSpy = vi.spyOn(document, "createElement").mockImplementation((tag) => {
        const node = originalCreate(tag);
        if (tag === "a") {
            node.click = click;
        }
        return node;
    });
    downloadFile("a.json", "{}", "application/json");
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
    createSpy.mockRestore();
    vi.unstubAllGlobals();
});

test("skland credential flow renders bindings", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    parseCredential.mockReturnValue({ cred: "cred", token: "token" });
    fetchBindingList.mockResolvedValue({ arkBindingList: [{ uid: "1", nickName: "博士", channelName: "官服", isOfficial: true }] });
    await app.handleSklandCredential({ preventDefault: vi.fn() });
    expect(app.state.bindingList).toHaveLength(1);
    expect(app.elements.bindingList.innerHTML).toContain("博士");
    // 粘贴提交后凭证写入 localStorage
    expect(JSON.parse(localStorage.getItem(SKLAND_CREDENTIAL_KEY))).toEqual({ cred: "cred", token: "token" });
});

test("bootstrap restores saved skland credential", async () => {
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "saved-cred", token: "saved-token" }));
    fetchBindingList.mockResolvedValue({ arkBindingList: [{ uid: "9", nickName: "博士", channelName: "官服", isOfficial: true }] });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.cred).toBe("saved-cred");
    expect(app.state.token).toBe("saved-token");
    expect(app.elements.credInput.value).toBe("saved-cred");
    expect(fetchBindingList).toHaveBeenCalled();
    expect(app.state.bindingList).toHaveLength(1);
});

test("bootstrap ignores corrupt saved credential", async () => {
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, "{not-json");
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.cred).toBe("");
    expect(fetchBindingList).not.toHaveBeenCalled();
    // 字段缺失（只有 cred 没有 token）同样忽略
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "c" }));
    const again = await initApp({ fetchImpl: makeFetchImpl() });
    expect(again.state.cred).toBe("");
    expect(fetchBindingList).not.toHaveBeenCalled();
});

test("bootstrap surfaces saved credential restore failure", async () => {
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "c", token: "t" }));
    fetchBindingList.mockRejectedValue(new Error("cred 失效"));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.cred).toBe("c");
    expect(app.state.error).toContain("自动恢复凭证失败");
    expect(app.state.bindingList).toHaveLength(0);
});

test("skland credential flow shows error", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    parseCredential.mockImplementation(() => {
        throw new Error("格式错误");
    });
    await app.handleSklandCredential({ preventDefault: vi.fn() });
    expect(app.state.error).toBe("格式错误");
});

test("binding select reads operator data and runs analysis", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.cred = "cred";
    app.state.token = "token";
    app.state.assignments = [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] }];
    getSklandOperatorData.mockResolvedValue({ operators: [{ charId: "char_002_amiya", name: "阿米娅", rarity: 5, profession: "CASTER", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10, maxModuleLevel: 1 }] });
    await app.handleBindingSelect("1");
    expect(app.state.userOperators).toHaveLength(1);
    expect(app.state.result).not.toBeNull();
});

test("binding select requires credential", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    await app.handleBindingSelect("1");
    expect(app.state.error).toContain("请先输入森空岛凭证");
});

test("binding select shows error on skland failure", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.cred = "cred";
    app.state.token = "token";
    getSklandOperatorData.mockRejectedValue(new Error("读取失败"));
    await app.handleBindingSelect("1");
    expect(app.state.error).toBe("读取失败");
});

test("yituliu token flow reads operators and runs analysis", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true, yituliu: yituliuInfo }) });
    app.state.assignments = [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "凯尔希", skill: 1, requirements: { level: 90 } }], groups: [] }];
    app.elements.yituliuTokenInput.value = "  tok  ";
    await app.handleYituliuToken({ preventDefault: vi.fn() });
    expect(app.state.userOperators).toHaveLength(3);
    expect(app.state.userOperators.find((item) => item.charId === "char_003_kalts").skill3).toBe(10);
    expect(app.state.result).not.toBeNull();
    // 提交时 Token 去除首尾空白后写入 localStorage（仅本机）
    expect(localStorage.getItem(YITULIU_TOKEN_KEY)).toBe("tok");
    expect(app.state.status).toContain("一图流");
});

test("yituliu token flow requires token input", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    await app.handleYituliuToken({ preventDefault: vi.fn() });
    expect(app.state.error).toContain("请先输入");
    expect(app.state.status).toBe("读取一图流练度失败");
});

test("yituliu token flow shows business error message", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ yituliu: { code: 20027, msg: "用户登录凭证解析错误", data: null } }) });
    app.elements.yituliuTokenInput.value = "tok";
    await app.handleYituliuToken({ preventDefault: vi.fn() });
    expect(app.state.error).toContain("无效");
    expect(app.state.userOperators).toHaveLength(0);
});

test("yituliu token flow prompts import when snapshot is empty", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ yituliu: { code: 200, msg: "操作成功", data: [] } }) });
    app.state.assignments = [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] }];
    app.state.userOperators = [{ charId: "char_002_amiya", name: "阿米娅", rarity: 5, profession: "CASTER", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10, maxModuleLevel: 0 }];
    app.elements.yituliuTokenInput.value = "tok";
    await app.handleYituliuToken({ preventDefault: vi.fn() });
    expect(app.state.error).toContain("我的干员");
    // 空快照不覆盖已有练度数据
    expect(app.state.userOperators).toHaveLength(1);
});

test("bootstrap auto-runs yituliu snapshot over skland credential", async () => {
    localStorage.setItem(YITULIU_TOKEN_KEY, "saved-token");
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "saved-cred", token: "saved-token" }));
    fetchAssignmentsSnapshot.mockResolvedValue({
        total: 1,
        assignments: [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "凯尔希", skill: 1, requirements: { level: 90 } }], groups: [] }],
        generatedAt: "2024-01-01T00:00:00Z",
    });
    const app = await initApp({ fetchImpl: makeFetchImpl({ yituliu: yituliuInfo }) });
    expect(app.state.yituliuToken).toBe("saved-token");
    expect(app.elements.yituliuTokenInput.value).toBe("saved-token");
    // 有缓存 Token 即自动读取快照进入分析
    expect(app.state.userOperators).toHaveLength(3);
    expect(app.state.result).not.toBeNull();
    expect(app.state.status).toContain("一图流");
    // 一图流优先时：森空岛凭证只回填输入框，不自动请求账号列表
    expect(app.elements.credInput.value).toBe("saved-cred");
    expect(fetchBindingList).not.toHaveBeenCalled();
});

test("bootstrap surfaces yituliu auto-restore failure", async () => {
    localStorage.setItem(YITULIU_TOKEN_KEY, "saved-token");
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "saved-cred", token: "saved-token" }));
    const app = await initApp({ fetchImpl: makeFetchImpl({ yituliu: { code: 20027, msg: "用户登录凭证解析错误", data: null } }) });
    expect(app.state.error).toContain("自动读取一图流练度失败");
    expect(app.state.error).toContain("无效");
    expect(app.state.userOperators).toHaveLength(0);
    // 失败不静默回退森空岛，用户可手动点「获取账号列表」切换渠道
    expect(fetchBindingList).not.toHaveBeenCalled();
});

test("bootstrap treats blank yituliu token as absent", async () => {
    localStorage.setItem(YITULIU_TOKEN_KEY, "   ");
    localStorage.setItem(SKLAND_CREDENTIAL_KEY, JSON.stringify({ cred: "saved-cred", token: "saved-token" }));
    fetchBindingList.mockResolvedValue({ arkBindingList: [] });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.state.yituliuToken).toBe("");
    // 空白 Token 视为未保存，森空岛照常自动恢复账号列表
    expect(fetchBindingList).toHaveBeenCalled();
});

test("manual import runs analysis", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.assignments = [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] }];
    app.elements.importInput.value = JSON.stringify([{ name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10 }]);
    app.handleImport();
    expect(app.state.userOperators).toHaveLength(1);
    expect(app.state.result).not.toBeNull();
});

test("manual import shows error for invalid json", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.elements.importInput.value = "not-json";
    app.handleImport();
    expect(app.state.error).toBeTruthy();
});

test("file input change imports selected file", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const content = JSON.stringify([{ name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10 }]);
    const file = new File([content], "operators.json", { type: "application/json" });
    Reflect.defineProperty(app.elements.importFileInput, "files", { configurable: true, value: [file] });
    app.elements.importFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(app.state.userOperators).toHaveLength(1));
    expect(app.elements.importInput.value).toBe(content);
});

test("file input change without files is ignored", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    Reflect.defineProperty(app.elements.importFileInput, "files", { configurable: true, value: undefined });
    expect(() => app.elements.importFileInput.dispatchEvent(new Event("change", { bubbles: true }))).not.toThrow();
});

test("invalid selected file shows error", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const file = new File(["not-json"], "operators.json", { type: "application/json" });
    Reflect.defineProperty(app.elements.importFileInput, "files", { configurable: true, value: [file] });
    app.elements.importFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(app.state.error).toBeTruthy());
});

test("upload file button triggers file input click", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const clickSpy = vi.spyOn(app.elements.importFileInput, "click");
    app.elements.uploadFileButton.dispatchEvent(new Event("click", { bubbles: true }));
    expect(clickSpy).toHaveBeenCalledOnce();
});

test("text area dragover and dragleave toggle highlight", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const dragOverEvent = new Event("dragover", { bubbles: true, cancelable: true });
    app.elements.importInput.dispatchEvent(dragOverEvent);
    expect(dragOverEvent.defaultPrevented).toBe(true);
    expect(app.elements.importInput.classList.contains("is-dragover")).toBe(true);
    app.elements.importInput.dispatchEvent(new Event("dragleave", { bubbles: true }));
    expect(app.elements.importInput.classList.contains("is-dragover")).toBe(false);
});

test("text area drop without data is ignored", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(() => app.elements.importInput.dispatchEvent(new Event("drop", { bubbles: true }))).not.toThrow();
});

test("text area drop imports dragged file", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const content = JSON.stringify([{ name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10 }]);
    const file = new File([content], "operators.json", { type: "application/json" });
    const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
    Reflect.defineProperty(dropEvent, "dataTransfer", { configurable: true, value: { files: [file] } });
    app.elements.importInput.dispatchEvent(dropEvent);
    expect(dropEvent.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(app.state.userOperators).toHaveLength(1));
});

test("sample data loads and analyzes", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.assignments = [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] }];
    app.loadSampleData();
    expect(app.state.userOperators).toHaveLength(2);
    expect(app.state.result).not.toBeNull();
});

test("recent toggle filters assignments to the last 6 months", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.recentToggle.checked).toBe(false);
    const now = Date.now();
    const recent = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
    const old = new Date(now - 220 * 24 * 60 * 60 * 1000).toISOString();
    app.state.assignments = [
        { id: 1, uploadTime: recent, required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] },
        { id: 2, uploadTime: old, required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] },
        { id: 3, uploadTime: "", required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] },
    ];
    app.loadSampleData();
    expect(app.state.result.summary.totalAssignments).toBe(3);
    app.elements.recentToggle.checked = true;
    app.elements.recentToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.recentOnly).toBe(true);
    expect(app.elements.recentToggle.checked).toBe(true);
    expect(app.state.result.summary.totalAssignments).toBe(1);
    app.elements.recentToggle.checked = false;
    app.elements.recentToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.recentOnly).toBe(false);
    expect(app.state.result.summary.totalAssignments).toBe(3);
});

test("recent toggle re-sorts rows by unsatisfiedCore desc", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const now = Date.now();
    const days = (n) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
    const need = (name) => [{ name, skill: 1, requirements: { elite: 2, level: 99 } }];
    app.state.assignments = [
        { id: 1, uploadTime: days(10), required: need("阿米娅"), groups: [] },
        { id: 2, uploadTime: days(20), required: need("阿米娅"), groups: [] },
        { id: 3, uploadTime: days(30), required: need("凯尔希"), groups: [] },
        { id: 4, uploadTime: days(220), required: need("凯尔希"), groups: [] },
        { id: 5, uploadTime: days(230), required: need("凯尔希"), groups: [] },
        { id: 6, uploadTime: days(240), required: need("凯尔希"), groups: [] },
    ];
    app.loadSampleData();
    // 全部作业：凯尔希未满足 4 > 阿米娅 2
    let html = app.elements.trainingTable.innerHTML;
    expect(html.indexOf("凯尔希")).toBeLessThan(html.indexOf("阿米娅"));
    // 勾选窗口切换后应重新按未满足必带作业降序
    app.elements.recentToggle.checked = true;
    app.elements.recentToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.recentOnly).toBe(true);
    // 仅近6个月：阿米娅未满足 2 > 凯尔希 1
    html = app.elements.trainingTable.innerHTML;
    expect(html.indexOf("阿米娅")).toBeLessThan(html.indexOf("凯尔希"));
});

test("standard mode toggle overrides requirements with max training", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.standardToggle.checked).toBe(false);
    const now = Date.now();
    app.state.assignments = [
        { id: 1, uploadTime: new Date(now - 1000).toISOString(), required: [{ name: "阿米娅", skill: 2, requirements: { level: 60, skill_level: 7, module: 1 } }], groups: [] },
    ];
    app.loadSampleData();
    let amiya = app.state.result.rows.find((row) => row.name === "阿米娅");
    // module 1 = X 型，普通模式无等级要求
    expect(amiya.target).toMatchObject({ elite: 2, level: 60, skill2: 7, module: 1, moduleLevel: 0 });
    app.elements.standardToggle.checked = true;
    app.elements.standardToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.standardMode).toBe(true);
    expect(app.elements.standardToggle.checked).toBe(true);
    // 5★阿米娅 -> 精2 80级；用到的技能2专三；X 型模组三级
    amiya = app.state.result.rows.find((row) => row.name === "阿米娅");
    expect(amiya.target).toMatchObject({ elite: 2, level: 80, skill2: 10, module: 1, moduleLevel: 3 });
    app.elements.standardToggle.checked = false;
    app.elements.standardToggle.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.standardMode).toBe(false);
    amiya = app.state.result.rows.find((row) => row.name === "阿米娅");
    expect(amiya.target).toMatchObject({ level: 60, skill2: 7, module: 1, moduleLevel: 0 });
});

test("rows are always sorted by unsatisfiedCore desc", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const makeRow = (name, unsatisfiedCore, score) => ({ name, unsatisfiedCore, score, coreGain: 0, groupGain: 0, totalGap: 0 });
    app.state.result = {
        summary: { totalAssignments: 0, readyCount: 0, notReadyCount: 0, involvedOperators: 0, ownedOperators: 0, missingOperators: 0 },
        assignmentResults: [],
        rows: [makeRow("塞雷娅", 2, 100), makeRow("阿米娅", 5, 1), makeRow("凯尔希", 5, 1)],
    };
    app.elements.filterInput.value = "";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    const html = app.elements.trainingTable.innerHTML;
    // 未满足必带作业 5 的在前、2 的在后；同分时按干员名
    expect(html.indexOf("阿米娅")).toBeLessThan(html.indexOf("凯尔希"));
    expect(html.indexOf("凯尔希")).toBeLessThan(html.indexOf("塞雷娅"));
});

test("export handlers show error when result is empty", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.handleExportJson();
    expect(app.state.error).toContain("暂无结果可导出");
    app.handleExportCsv();
    expect(app.state.error).toContain("暂无结果可导出");
});

test("export handlers download when result exists", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = {
        summary: { totalAssignments: 0, readyCount: 0, notReadyCount: 0, involvedOperators: 0, ownedOperators: 0, missingOperators: 0 },
        assignmentResults: [],
        rows: [
            { name: "阿米娅", user: { elite: 2 }, score: 100, coreGain: 1, groupGain: 0, unsatisfiedCore: 1, totalGap: 5 },
            { name: "凯尔希", user: null, score: 50, coreGain: 0, groupGain: 1, unsatisfiedCore: 0, totalGap: 1000 },
            { name: "塞雷娅", user: { elite: 2 }, score: 10, coreGain: 0, groupGain: 0, unsatisfiedCore: 0, totalGap: 0 },
        ],
    };
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const blobs = [];
    vi.stubGlobal("Blob", class Blob {
        constructor(parts, options) {
            this.parts = parts;
            this.options = options;
            blobs.push(this);
        }
    });
    app.handleExportJson();
    app.handleExportCsv();
    vi.unstubAllGlobals();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    // CSV 状态列与页面徽章一致：三行分别为待培养、未拥有、已达标
    const csv = blobs[1].parts.join("");
    expect(csv).toContain("待培养");
    expect(csv).toContain("未拥有");
    expect(csv).toContain("已达标");
});

// ── 导出培养计划（MAA「干员培养」剪贴板格式）──

// costBreakdown 默认为空对象：有成本数据的行首复选框才可用（null 是无缺口行，复选框禁用）
const planRow = (name, { user, target, unsatisfiedCore = 0, score = 0, totalGap = 0, costBreakdown = {} } = {}) => ({
    name,
    user,
    target,
    unsatisfiedCore,
    score,
    totalGap,
    costBreakdown,
    coreGain: 0,
    groupGain: 0,
});

// 勾选指定干员的行首复选框：导出范围以勾选为准
const checkRows = (app, names) => {
    app.state.materialSelection = new Set(names);
};

const planResult = (rows) => ({
    summary: { totalAssignments: 0, readyCount: 0, notReadyCount: 0, involvedOperators: rows.length, ownedOperators: 0, missingOperators: 0 },
    assignmentResults: [],
    rows,
});

const stubClipboard = (value) => {
    const original = navigator.clipboard;
    Reflect.defineProperty(navigator, "clipboard", { configurable: true, value });
    return () => Reflect.defineProperty(navigator, "clipboard", { configurable: true, value: original });
};

const chenTarget = { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 10 };

test("buildMaaTrainingPlan maps target requirements to MAA plan fields", () => {
    const rows = [planRow("陈", {
        user: { charId: "char_chen", name: "陈", profession: "WARRIOR" },
        target: chenTarget,
    })];
    const { plans, skippedUnowned, skippedUnsupported } = buildMaaTrainingPlan(rows, operatorMeta);
    expect(plans).toHaveLength(1);
    // 键序即剪贴板 JSON 的字段顺序，与 MAA 文档示例保持一致
    expect(Object.keys(plans[0])).toEqual(["role", "name", "elite", "level", "skill_level", "skill_mastery"]);
    expect(plans[0]).toEqual({ role: "Warrior", name: "陈", elite: 2, level: 60, skill_level: 7, skill_mastery: [0, 0, 3] });
    expect(skippedUnowned).toBe(0);
    expect(skippedUnsupported).toBe(0);
});

test("buildMaaTrainingPlan converts mastery ranks and keeps the reserved level field", () => {
    const rows = [planRow("陈", {
        user: { charId: "char_chen", name: "陈", profession: "WARRIOR" },
        target: { elite: 2, level: 0, skill1: 8, skill2: 9 },
    })];
    const { plans } = buildMaaTrainingPlan(rows, operatorMeta);
    // 内部技能值 8/9/10 表示专一/二/三：公共等级封顶 7，专精 = 值 - 7；level 是 MAA 预留字段，恒带上
    expect(plans[0].level).toBe(0);
    expect(plans[0].skill_level).toBe(7);
    expect(plans[0].skill_mastery).toEqual([1, 2, 0]);
});

test("buildMaaTrainingPlan maps every profession to its MAA role", () => {
    const professions = {
        WARRIOR: "Warrior",
        PIONEER: "Pioneer",
        TANK: "Tank",
        MEDIC: "Medic",
        SUPPORT: "Support",
        CASTER: "Caster",
        SNIPER: "Sniper",
        SPECIAL: "Special",
    };
    const rows = Object.entries(professions).map(([profession], index) => planRow(`干员${index}`, {
        user: { charId: `char_${profession}`, profession },
        target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
    }));
    const { plans } = buildMaaTrainingPlan(rows, { nameToCharId: {}, operators: {} });
    expect(plans.map((plan) => plan.role)).toEqual(Object.values(professions));
});

test("buildMaaTrainingPlan falls back to the user profile and omits role when unknown", () => {
    const rows = [
        // 无精英化要求的目标：elite 回退为 0（level/skill 语义相同）
        planRow("神秘干员", { user: { name: "神秘干员", charId: "char_unknown", profession: "MEDIC" }, target: { level: 55, skill1: 4, skill2: 0, skill3: 0 } }),
        planRow("无职干员", { user: { name: "无职干员" }, target: { elite: 1, level: 55, skill1: 4, skill2: 0, skill3: 0 } }),
    ];
    const { plans } = buildMaaTrainingPlan(rows, undefined);
    expect(plans[0].role).toBe("Medic");
    expect(plans[0].elite).toBe(0);
    expect(Object.keys(plans[1])).toEqual(["name", "elite", "level", "skill_level", "skill_mastery"]);
});

test("buildMaaTrainingPlan skips unowned operators and amiya forms", () => {
    const target = { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 };
    const rows = [
        planRow("银灰", { user: null, target }),
        planRow("阿米娅", { user: { charId: "char_002_amiya", profession: "CASTER" }, target }),
        planRow("阿米娅（近卫）", { user: { charId: "char_1001_amiya2", profession: "WARRIOR" }, target }),
        planRow("凯尔希", { user: { charId: "char_003_kalts", profession: "MEDIC" }, target }),
    ];
    const { plans, skippedUnowned, skippedUnsupported } = buildMaaTrainingPlan(rows, operatorMeta);
    expect(plans.map((plan) => plan.name)).toEqual(["凯尔希"]);
    expect(skippedUnowned).toBe(1);
    expect(skippedUnsupported).toBe(2);
});

test("buildMaaTrainingPlan clamps baseline skill levels to unset", () => {
    // 技能 1 级是游戏基线（无培养意义）；MaaCore 校验 skill_level 只接受 2-7，
    // 输出 1 会让整份计划在 set_params 处被拒，故按未设置（0）导出
    const baseline = [planRow("陈", {
        user: { charId: "char_chen", name: "陈", profession: "WARRIOR" },
        target: { elite: 1, level: 55, skill1: 1, skill2: 0, skill3: 0 },
    })];
    expect(buildMaaTrainingPlan(baseline, operatorMeta).plans[0].skill_level).toBe(0);
    // 其余技能要求超过基线时取最大值，基线要求不影响结果
    const mixed = [planRow("陈", {
        user: { charId: "char_chen", name: "陈", profession: "WARRIOR" },
        target: { elite: 2, level: 60, skill1: 1, skill2: 0, skill3: 10 },
    })];
    const mixedPlan = buildMaaTrainingPlan(mixed, operatorMeta).plans[0];
    expect(mixedPlan.skill_level).toBe(7);
    expect(mixedPlan.skill_mastery).toEqual([0, 0, 3]);
});

test("buildMaaTrainingPlan skips rows the user already satisfies", () => {
    // 精英化 / 技能等级 / 专精三项均已达到计划目标：导出后在 MAA 里没有可培养项，
    // 运行时仍要进游戏定位一次干员才判定跳过，这里直接跳过并计数
    const rows = [
        planRow("陈", {
            user: { charId: "char_chen", name: "陈", profession: "WARRIOR", elite: 2, level: 90, skill1: 10, skill2: 10, skill3: 10 },
            target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
        }),
        // 只差等级：level 是 MAA 不解析的预留字段，计划里同样没有可培养项
        planRow("凯尔希", {
            user: { charId: "char_003_kalts", name: "凯尔希", profession: "MEDIC", elite: 2, level: 40, skill1: 7, skill2: 7, skill3: 7 },
            target: { elite: 2, level: 90, skill1: 7, skill2: 0, skill3: 0 },
        }),
    ];
    const { plans, skippedSatisfied } = buildMaaTrainingPlan(rows, operatorMeta);
    expect(plans).toEqual([]);
    expect(skippedSatisfied).toBe(2);
});

test("buildMaaTrainingPlan keeps rows with any unmet trainable target", () => {
    // 任一维度未达标就导出完整目标，MAA 运行时只补未达标的部分
    const rows = [
        // 仅专精未满（专一 → 目标专三）
        planRow("陈", {
            user: { charId: "char_chen", name: "陈", profession: "WARRIOR", elite: 2, level: 90, skill1: 8 },
            target: { elite: 2, level: 60, skill1: 10, skill2: 0, skill3: 0 },
        }),
        // 仅技能等级未满
        planRow("凯尔希", {
            user: { charId: "char_003_kalts", name: "凯尔希", profession: "MEDIC", elite: 2, level: 90, skill1: 4, skill2: 4, skill3: 4 },
            target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
        }),
        // 仅精英化未满
        planRow("芬", {
            user: { charId: "char_123_fang", name: "芬", profession: "PIONEER", elite: 0, level: 30, skill1: 1 },
            target: { elite: 1, level: 55, skill1: 0, skill2: 0, skill3: 0 },
        }),
    ];
    const { plans, skippedSatisfied } = buildMaaTrainingPlan(rows, operatorMeta);
    expect(plans.map((plan) => plan.name)).toEqual(["陈", "凯尔希", "芬"]);
    expect(skippedSatisfied).toBe(0);
});

test("buildMaaTrainingPlan skips rows without trainable goals", () => {
    // MAA 可表达的培养目标只有精英化与技能；1★/2★ 干员无技能且不可精英化，
    // 目标两者皆无（满级即达标）时导出空条目没有培养意义
    const rows = [
        planRow("Lancet-2", { user: { charId: "char_285_medic2", name: "Lancet-2", profession: "MEDIC" }, target: { elite: 0, level: 30, skill1: 0, skill2: 0, skill3: 0 } }),
        planRow("陈", { user: { charId: "char_chen", name: "陈", profession: "WARRIOR" }, target: chenTarget }),
        // 无精英化目标但有技能目标的行仍导出：elite 0 由 MAA GUI 序列化端省略
        planRow("芬", { user: { charId: "char_123_fang", name: "芬", profession: "PIONEER" }, target: { elite: 0, level: 55, skill1: 7, skill2: 0, skill3: 0 } }),
    ];
    const { plans, skippedNoGoal } = buildMaaTrainingPlan(rows, operatorMeta);
    expect(plans.map((plan) => plan.name)).toEqual(["陈", "芬"]);
    expect(plans[1]).toMatchObject({ elite: 0, skill_level: 7 });
    expect(skippedNoGoal).toBe(1);
});

test("buildMaaTrainingPlan returns empty plans for missing rows", () => {
    expect(buildMaaTrainingPlan(undefined, operatorMeta)).toEqual({ plans: [], skippedUnowned: 0, skippedSatisfied: 0, skippedUnsupported: 0, skippedNoGoal: 0 });
});

test("export plan shows error when result is empty", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    await app.handleExportPlan();
    expect(app.state.error).toContain("暂无结果可导出");
});

test("export plan copies checked rows to the clipboard and reports skipped ones", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([
        planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, unsatisfiedCore: 1, score: 100, totalGap: 10 }),
        planRow("阿米娅", { user: { charId: "char_002_amiya", profession: "CASTER" }, target: chenTarget, score: 50, totalGap: 20 }),
        planRow("凯尔希", { user: null, target: chenTarget, score: 30, totalGap: 1000 }),
        // 已勾选但三项练度均已满足（如只缺模组）：跳过
        planRow("德克萨斯", {
            user: { charId: "char_102_texas", profession: "PIONEER", elite: 2, level: 90, skill1: 10, skill2: 10, skill3: 10 },
            target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
            totalGap: 5,
        }),
        // 已勾选，但 MAA 无可培养目标（无精英化要求、作业不涉及技能）
        planRow("芬", { user: { charId: "char_123_fang", profession: "PIONEER" }, target: { elite: 0, level: 55, skill1: 0, skill2: 0, skill3: 0 }, totalGap: 20 }),
    ]);
    checkRows(app, ["陈", "阿米娅", "凯尔希", "德克萨斯", "芬"]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual([
        { role: "Warrior", name: "陈", elite: 2, level: 60, skill_level: 7, skill_mastery: [0, 0, 3] },
    ]);
    // 复制成功的提示以对话框呈现（状态栏区域窄且易被忽略）
    expect(app.elements.planDoneDialog.hasAttribute("open")).toBe(true);
    expect(app.elements.planDoneMessage.textContent).toContain("已复制 1 名干员的培养计划");
    // 阿米娅形态 MAA 不支持、凯尔希未拥有、德克萨斯练度已满足、芬无可培养目标，都要在提示里交代
    expect(app.elements.planDoneMessage.textContent).toContain("已跳过 1 名未拥有、1 名已满足目标、1 名阿米娅形态、1 名无可培养目标");
    app.elements.planDoneCloseButton.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.elements.planDoneDialog.hasAttribute("open")).toBe(false);
});

test("export plan leaves unchecked rows out, including satisfied rows with a disabled checkbox", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([
        planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 }),
        // 手动取消勾选：仍在清单里，但不导出
        planRow("凯尔希", { user: { charId: "char_003_kalts", profession: "MEDIC" }, target: chenTarget, totalGap: 10 }),
        // 已满足全部目标、无材料缺口的行：行首复选框禁用，即使留在勾选集合里也视作未勾选
        planRow("德克萨斯", {
            user: { charId: "char_102_texas", profession: "PIONEER", elite: 2, level: 90, skill1: 10, skill2: 10, skill3: 10 },
            target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
            totalGap: 0,
            costBreakdown: null,
        }),
    ]);
    checkRows(app, ["陈", "德克萨斯"]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual([
        { role: "Warrior", name: "陈", elite: 2, level: 60, skill_level: 7, skill_mastery: [0, 0, 3] },
    ]);
    // 未勾选的行不属于导出范围，不出现在跳过说明里
    expect(app.elements.planDoneMessage.textContent).not.toContain("已跳过");
});

test("export plan follows the selection pruned by the search filter", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([
        planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 }),
        planRow("凯尔希", { user: null, target: chenTarget, totalGap: 1000 }),
    ]);
    checkRows(app, ["陈", "凯尔希"]);
    app.elements.filterInput.value = "陈";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    const parsed = JSON.parse(writeText.mock.calls[0][0]);
    expect(parsed.map((plan) => plan.name)).toEqual(["陈"]);
    // 被筛掉的干员随筛选被取消勾选，不出现在跳过说明里
    expect(app.elements.planDoneMessage.textContent).not.toContain("已跳过");
});

test("export plan reports when nothing is exportable", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    // 全部不计：没有勾选任何行
    app.state.result = planResult([planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 })]);
    app.elements.materialClear.dispatchEvent(new Event("click", { bubbles: true }));
    await app.handleExportPlan();
    expect(app.state.error).toContain("没有勾选");
    expect(writeText).not.toHaveBeenCalled();
    // 勾选集合里只剩无材料缺口的行：复选框禁用，同样视作没有勾选
    app.state.result = planResult([planRow("陈", {
        user: { charId: "char_chen", profession: "WARRIOR", elite: 2, level: 90, skill1: 10, skill2: 10, skill3: 10 },
        target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
        totalGap: 0,
        costBreakdown: null,
    })]);
    checkRows(app, ["陈"]);
    await app.handleExportPlan();
    expect(app.state.error).toContain("没有勾选");
    expect(writeText).not.toHaveBeenCalled();
    // 勾选的行 MAA 都无法培养：行都在但没有可导出的计划
    app.state.result = planResult([planRow("凯尔希", { user: null, target: chenTarget, totalGap: 1000 })]);
    checkRows(app, ["凯尔希"]);
    await app.handleExportPlan();
    expect(app.state.error).toContain("勾选的干员均无法由 MAA 培养");
    expect(writeText).not.toHaveBeenCalled();
    // 勾选的行练度均已满足：同样没有可导出的计划
    app.state.result = planResult([planRow("陈", {
        user: { charId: "char_chen", profession: "WARRIOR", elite: 2, level: 90, skill1: 10, skill2: 10, skill3: 10 },
        target: { elite: 2, level: 60, skill1: 7, skill2: 0, skill3: 0 },
        totalGap: 5,
    })]);
    checkRows(app, ["陈"]);
    await app.handleExportPlan();
    expect(app.state.error).toContain("勾选的干员均无法由 MAA 培养");
    expect(writeText).not.toHaveBeenCalled();
    restore();
});

test("export plan follows the recent window toggle", async () => {
    // 提供成本数据：行首复选框可用，首次分析默认全选即导出范围
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    const now = Date.now();
    const days = (n) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
    app.state.assignments = [
        { id: 1, uploadTime: days(30), required: [{ name: "凯尔希", skill: 1, requirements: { elite: 1 } }], groups: [] },
        { id: 2, uploadTime: days(220), required: [{ name: "陈", skill: 1, requirements: { elite: 1 } }], groups: [] },
    ];
    app.elements.importInput.value = JSON.stringify([
        { name: "陈", elite: 0, level: 30, skill1: 4, skill2: 0, skill3: 0 },
        { name: "凯尔希", elite: 0, level: 30, skill1: 4, skill2: 0, skill3: 0 },
    ]);
    app.handleImport();
    app.elements.recentToggle.checked = true;
    app.elements.recentToggle.dispatchEvent(new Event("change", { bubbles: true }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    // 220 天前的作业超出 180 天窗口，陈的目标不应再出现在导出里
    expect(JSON.parse(writeText.mock.calls[0][0]).map((plan) => plan.name)).toEqual(["凯尔希"]);
});

test("export plan matches the standard training mode", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    app.state.assignments = [
        { id: 1, uploadTime: new Date(Date.now() - 1000).toISOString(), required: [{ name: "凯尔希", skill: 1, requirements: {} }], groups: [] },
    ];
    app.elements.importInput.value = JSON.stringify([{ name: "凯尔希", elite: 0, level: 30, skill1: 4, skill2: 0, skill3: 0 }]);
    app.handleImport();
    app.elements.standardToggle.checked = true;
    app.elements.standardToggle.dispatchEvent(new Event("change", { bubbles: true }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    // 标准练度：6★ 精二 90 级，作业用到的技能 1 专三，公共等级封顶 7
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual([
        { role: "Medic", name: "凯尔希", elite: 2, level: 90, skill_level: 7, skill_mastery: [3, 0, 0] },
    ]);
});

test("export plan keeps skill-less operators out of the standard training mode", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    app.state.assignments = [
        { id: 1, uploadTime: new Date(Date.now() - 1000).toISOString(), required: [{ name: "Lancet-2", skill: 1, requirements: {} }], groups: [] },
        { id: 2, uploadTime: new Date(Date.now() - 1000).toISOString(), required: [{ name: "凯尔希", skill: 1, requirements: {} }], groups: [] },
    ];
    // 1★ 的 Lancet-2 已满级且无技能可练：不进入导出，也不再被推荐精2+专精
    app.elements.importInput.value = JSON.stringify([
        { name: "Lancet-2", elite: 0, level: 30, skill1: 1, skill2: 1, skill3: 0 },
        { name: "凯尔希", elite: 0, level: 30, skill1: 4, skill2: 0, skill3: 0 },
    ]);
    app.handleImport();
    app.elements.standardToggle.checked = true;
    app.elements.standardToggle.dispatchEvent(new Event("change", { bubbles: true }));
    const lancet = app.state.result.rows.find((row) => row.name === "Lancet-2");
    expect(lancet.totalGap).toBe(0);
    expect(lancet.target).toMatchObject({ elite: 0, level: 30, skill1: 0 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    restore();
    expect(JSON.parse(writeText.mock.calls[0][0]).map((plan) => plan.name)).toEqual(["凯尔希"]);
    // 已满级的 Lancet-2 无缺口、行首复选框禁用，压根不进入导出范围，不计入跳过说明
    expect(app.elements.planDoneMessage.textContent).not.toContain("已跳过");
});

test("export plan follows the row checkboxes through the analysis flow", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    app.state.assignments = [{
        id: 1,
        uploadTime: new Date(Date.now() - 1000).toISOString(),
        required: [
            { name: "泡普卡", skill: 1, requirements: { elite: 1 } },
            { name: "月见夜", skill: 1, requirements: { elite: 1 } },
        ],
        groups: [],
    }];
    app.elements.importInput.value = JSON.stringify([
        { charId: "char_low", name: "泡普卡", elite: 0, level: 1, skill1: 1 },
        { charId: "char_low2", name: "月见夜", elite: 0, level: 1, skill1: 1 },
    ]);
    app.handleImport();
    // 首次分析默认全选：两名干员都在导出范围内
    const writeText = vi.fn().mockResolvedValue(undefined);
    const restore = stubClipboard({ writeText });
    await app.handleExportPlan();
    expect(JSON.parse(writeText.mock.calls[0][0]).map((plan) => plan.name)).toEqual(["泡普卡", "月见夜"]);
    // 取消泡普卡的行首复选框：导出范围随之收窄
    const checkbox = [...app.elements.trainingTable.querySelectorAll(".material-select")]
        .find((input) => input.dataset.name === "泡普卡");
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    await app.handleExportPlan();
    restore();
    expect(JSON.parse(writeText.mock.calls[1][0]).map((plan) => plan.name)).toEqual(["月见夜"]);
});

test("export plan opens a manual-copy dialog when the clipboard rejects", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 })]);
    checkRows(app, ["陈"]);
    const select = vi.fn();
    app.elements.planCopyTextarea.select = select;
    const restore = stubClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    await app.handleExportPlan();
    restore();
    expect(app.elements.planCopyDialog.hasAttribute("open")).toBe(true);
    expect(JSON.parse(app.elements.planCopyTextarea.value)).toEqual([
        { role: "Warrior", name: "陈", elite: 2, level: 60, skill_level: 7, skill_mastery: [0, 0, 3] },
    ]);
    // 弹窗打开即全选，用户直接 Ctrl+C
    expect(select).toHaveBeenCalledTimes(1);
    expect(app.state.status).toContain("复制失败，请在弹窗中手动复制");
});

test("export plan falls back when the clipboard API is unavailable", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 })]);
    checkRows(app, ["陈"]);
    const restore = stubClipboard(undefined);
    await app.handleExportPlan();
    restore();
    expect(app.elements.planCopyDialog.hasAttribute("open")).toBe(true);
    expect(app.elements.planCopyTextarea.value).not.toBe("");
});

test("plan copy dialog closes via its close button", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.result = planResult([planRow("陈", { user: { charId: "char_chen", profession: "WARRIOR" }, target: chenTarget, totalGap: 10 })]);
    checkRows(app, ["陈"]);
    app.elements.planCopyTextarea.select = vi.fn();
    const restore = stubClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    await app.handleExportPlan();
    restore();
    expect(app.elements.planCopyDialog.hasAttribute("open")).toBe(true);
    app.elements.planCopyCloseButton.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.elements.planCopyDialog.hasAttribute("open")).toBe(false);
});

test("runAnalysis returns early when static data or assignments are missing", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.operatorMeta = null;
    app.state.assignments = [];
    app.loadSampleData();
    expect(app.state.result).toBeNull();
});

test("refreshAssignments reruns analysis when operators are loaded", async () => {
    fetchAssignmentsSnapshot.mockResolvedValue({ total: 1, assignments: [{ id: 1, uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] }], generatedAt: "2024-01-01T00:00:00Z" });
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.userOperators = [{ charId: "char_002_amiya", name: "阿米娅", elite: 2, level: 60, skill1: 7, skill2: 10, skill3: 10, maxModuleLevel: 1 }];
    await app.refreshAssignments(false);
    expect(app.state.result).not.toBeNull();
});

test("refreshAssignments without live rejects on snapshot failure", async () => {
    fetchAssignmentsSnapshot.mockRejectedValue(new Error("snapshot down"));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    await expect(app.refreshAssignments(false)).rejects.toThrow("snapshot down");
});

test("binding click delegation handles button and empty target", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.cred = "cred";
    app.state.token = "token";
    app.elements.bindingList.innerHTML = "<button class=\"binding-button\" data-uid=\"1\">博士</button><span>other</span>";
    getSklandOperatorData.mockResolvedValue({ operators: [] });
    const button = app.elements.bindingList.querySelector(".binding-button");
    button.dispatchEvent(new Event("click", { bubbles: true }));
    await Promise.resolve();
    const other = app.elements.bindingList.querySelector("span");
    other.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.elements.bindingList.innerHTML).toContain("博士");
});

test("requireModule toggle does not rerun without operators", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.elements.requireModuleInput.checked = true;
    app.elements.requireModuleInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.requireModule).toBe(true);
});

test("切换分析开关后重新计算并重新勾选行首复选框", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    const now = Date.now();
    const days = (n) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
    const need = (name) => [{ name, skill: 1, requirements: { elite: 1 } }];
    app.state.assignments = [
        { id: 1, uploadTime: days(30), required: need("泡普卡"), groups: [] },
        { id: 2, uploadTime: days(220), required: need("月见夜"), groups: [] },
    ];
    app.elements.importInput.value = JSON.stringify([
        { charId: "char_low", name: "泡普卡", elite: 0, level: 1, skill1: 1 },
        { charId: "char_low2", name: "月见夜", elite: 0, level: 1, skill1: 1 },
    ]);
    app.handleImport();
    const checkedNames = () => [...app.elements.trainingTable.querySelectorAll(".material-select:checked")]
        .map((input) => input.dataset.name);
    const toggle = (element, checked) => {
        element.checked = checked;
        element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    expect(checkedNames()).toEqual(["泡普卡", "月见夜"]);
    // 仅近6个月：月见夜随老作业消失；切回后重新出现，必须重新勾选，而不是沿用旧勾选集合的交集
    toggle(app.elements.recentToggle, true);
    expect(checkedNames()).toEqual(["泡普卡"]);
    toggle(app.elements.recentToggle, false);
    expect(checkedNames()).toEqual(["泡普卡", "月见夜"]);
    // 手动取消勾选后切换「标准练度」：结果行已变，回到默认全选
    app.elements.materialClear.dispatchEvent(new Event("click", { bubbles: true }));
    expect(checkedNames()).toEqual([]);
    toggle(app.elements.standardToggle, true);
    expect(checkedNames()).toEqual(["泡普卡", "月见夜"]);
    // 重置后的全选仍受当前筛选剪枝：被筛掉的行不会被重新勾选
    app.elements.filterInput.value = "泡普卡";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    toggle(app.elements.standardToggle, false);
    expect(checkedNames()).toEqual(["泡普卡"]);
    expect(app.state.materialSelection.has("月见夜")).toBe(false);
    // 「模组计入判定」同理
    app.elements.filterInput.value = "";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    app.elements.materialClear.dispatchEvent(new Event("click", { bubbles: true }));
    toggle(app.elements.requireModuleInput, false);
    expect(checkedNames()).toEqual(["泡普卡", "月见夜"]);
});

test("refresh button click triggers incremental refresh", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.elements.refreshButton.dispatchEvent(new Event("click", { bubbles: true }));
    await vi.waitFor(() => expect(app.state.assignmentSource).toBe("live"));
});

test("skland command is populated and copy succeeds", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.sklandCommand.textContent).toBe(SKLAND_COMMAND);
    const originalClipboard = navigator.clipboard;
    Reflect.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.useFakeTimers();
    await app.handleCopyCommand();
    expect(app.state.status).toBe("命令已复制");
    expect(app.elements.copyCommandButton.textContent).toBe("已复制");
    vi.advanceTimersByTime(COPY_RESET_DELAY_MS);
    expect(app.elements.copyCommandButton.textContent).toBe("复制命令");
    vi.useRealTimers();
    Reflect.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
});

test("copy command failure shows error", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    const originalClipboard = navigator.clipboard;
    Reflect.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    await app.handleCopyCommand();
    expect(app.state.error).toContain("复制失败");
    Reflect.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
});

test("render handles missing rows and status fallback", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.status = "";
    app.state.result = {
        summary: { totalAssignments: 0, readyCount: 0, notReadyCount: 0, involvedOperators: 0, ownedOperators: 0, missingOperators: 0 },
        assignmentResults: undefined,
        rows: undefined,
    };
    app.elements.filterInput.value = "x";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.state.filterText).toBe("x");
});

test("filter and checkbox controls update state and render", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.assignments = [
        { id: 1, title: "阿米娅", stageName: "阿米娅", uploadTime: new Date().toISOString(), required: [{ name: "阿米娅", skill: 1, requirements: { level: 90 } }], groups: [] },
        { id: 2, title: "凯尔希", stageName: "凯尔希", uploadTime: new Date().toISOString(), required: [{ name: "凯尔希", skill: 1, requirements: { level: 90 } }], groups: [] },
    ];
    app.loadSampleData();

    app.elements.filterInput.value = "阿米娅";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.state.filterText).toBe("阿米娅");

    app.elements.onlyPendingInput.checked = true;
    app.elements.onlyPendingInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.onlyPending).toBe(true);

    app.elements.onlyMissingInput.checked = true;
    app.elements.onlyMissingInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.onlyMissing).toBe(true);

    app.elements.requireModuleInput.checked = true;
    app.elements.requireModuleInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.requireModule).toBe(true);
});

test("first visit opens the intro dialog and records the visit", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog.hasAttribute("open")).toBe(true);
    expect(Number(localStorage.getItem(LAST_VISIT_KEY))).toBeGreaterThan(0);
});

test("visit within the remind window keeps the intro dialog closed", async () => {
    const before = Date.now();
    localStorage.setItem(LAST_VISIT_KEY, String(before - 10 * 24 * 60 * 60 * 1000));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog.hasAttribute("open")).toBe(false);
    // 未弹窗也要刷新时间戳，从最近一次访问起算
    expect(Number(localStorage.getItem(LAST_VISIT_KEY))).toBeGreaterThanOrEqual(before);
});

test("visit older than the remind window opens the intro dialog again", async () => {
    localStorage.setItem(LAST_VISIT_KEY, String(Date.now() - (INTRO_REMIND_DAYS + 1) * 24 * 60 * 60 * 1000));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog.hasAttribute("open")).toBe(true);
});

test("unparsable visit timestamp is treated as a first visit", async () => {
    localStorage.setItem(LAST_VISIT_KEY, "not-a-timestamp");
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog.hasAttribute("open")).toBe(true);
});

test("intro dialog opens even when assignments fail to load", async () => {
    fetchAssignmentsSnapshot.mockRejectedValue(new Error("snapshot down"));
    fetchAssignmentsDelta.mockRejectedValue(new Error("network down"));
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog.hasAttribute("open")).toBe(true);
});

test("intro close button dismisses the dialog", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.elements.introCloseButton.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.elements.introDialog.hasAttribute("open")).toBe(false);
});

test("intro uses the native dialog API when available", async () => {
    const showModal = vi.fn();
    const close = vi.fn();
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.elements.introDialog.showModal = showModal;
    app.elements.introDialog.close = close;
    localStorage.removeItem(LAST_VISIT_KEY);
    app.maybeShowIntro();
    app.elements.introCloseButton.dispatchEvent(new Event("click", { bubbles: true }));
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
});

test("养成成本数据加载成功：成本索引、信息表（含补丁）与升级表就绪", async () => {
    const app = await setupAnalyzedApp();
    expect(app.state.costIndex).not.toBeNull();
    expect(app.state.levelCostTable).toEqual(levelCostTable);
    // itemInfoMap 由上游条目与本站补丁合并：补丁含两条证章
    expect(app.state.itemInfoMap["30014"].itemName).toBe("全新装置");
    expect(app.state.itemInfoMap.mod_update_token_1.itemName).toBe("数据增补条");
    expect(app.state.itemInfoMap.mod_update_token_2.itemName).toBe("数据增补仪");
    // 默认全选：材料区标题含 1 名干员
    expect(app.elements.materialTitle.textContent).toContain("1");
});

test("清单行首复选框：取消勾选与重新勾选更新材料区", async () => {
    const app = await setupAnalyzedApp();
    const checkbox = app.elements.trainingTable.querySelector(".material-select");
    expect(checkbox.dataset.name).toBe("阿米娅");
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.materialSelection.has("阿米娅")).toBe(false);
    expect(app.elements.materialTitle.textContent).toContain("0");
    // render 已重建表格，需重新查询当前复选框节点
    const rechecked = app.elements.trainingTable.querySelector(".material-select");
    rechecked.checked = true;
    rechecked.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.materialSelection.has("阿米娅")).toBe(true);
    expect(app.elements.materialTitle.textContent).toContain("1");
});

test("勾选集合未初始化时清单复选框 change 直接忽略", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    app.state.materialSelection = null;
    app.elements.trainingTable.innerHTML = "<input type=\"checkbox\" class=\"material-select\" data-name=\"阿米娅\">";
    expect(() => app.elements.trainingTable.dispatchEvent(new Event("change", { bubbles: true }))).not.toThrow();
});

test("星级与优先级筛选按行匹配，不命中的行被隐藏", async () => {
    const app = await setupAnalyzedApp();
    // material-filters 注入勾选项：6星与极高优先级
    app.elements.materialFilters.innerHTML = [
        "<input type=\"checkbox\" data-rarity=\"6\" checked>",
        "<input type=\"checkbox\" data-tier=\"极高\" checked>",
    ].join("");
    app.elements.filterInput.value = "";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    // 阿米娅 5星：不满足 6 星筛选 -> 清单为空
    expect(app.elements.trainingTable.innerHTML).toContain("暂无培养需求");
    // 等值命中：5星
    app.elements.materialFilters.innerHTML = "<input type=\"checkbox\" data-rarity=\"5\" checked>";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.elements.trainingTable.innerHTML).toContain("阿米娅");
    // 聚合分支「3星及以下」：5星不命中
    app.elements.materialFilters.innerHTML = "<input type=\"checkbox\" data-rarity=\"3\" checked>";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.elements.trainingTable.innerHTML).toContain("暂无培养需求");
    // 加入3星干员泡普卡后命中聚合分支
    app.state.assignments = [{
        id: 2,
        uploadTime: new Date().toISOString(),
        required: [{ name: "泡普卡", skill: 1, requirements: { elite: 1 } }],
        groups: [],
    }];
    app.elements.importInput.value = JSON.stringify([
        { charId: "char_002_amiya", name: "阿米娅", elite: 0, level: 1, skill1: 1 },
        { charId: "char_low", name: "泡普卡", elite: 0, level: 1, skill1: 1 },
    ]);
    app.handleImport();
    expect(app.elements.trainingTable.innerHTML).toContain("泡普卡");
    expect(app.elements.trainingTable.innerHTML).not.toContain("阿米娅");
});

test("养成优先级筛选：不匹配的干员被隐藏", async () => {
    const app = await setupAnalyzedApp();
    // 阿米娅 score 1060 落入「高」档；筛选「低」-> 无命中
    app.elements.materialFilters.innerHTML = "<input type=\"checkbox\" data-tier=\"低\" checked>";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.elements.trainingTable.innerHTML).toContain("暂无培养需求");
    // 匹配实际档位（score 1060 落入「高」档）-> 命中
    app.elements.materialFilters.innerHTML = "<input type=\"checkbox\" data-tier=\"高\" checked>";
    app.elements.filterInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(app.elements.trainingTable.innerHTML).toContain("阿米娅");
});

test("未拥有且无法解析 charId 的干员：三级回退均落空，材料行为空", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    // 未知名称的未拥有干员：user.charId、nameToCharId 均无 -> attachMaterials 收到空 charId
    app.state.assignments = [{
        id: 1,
        uploadTime: new Date().toISOString(),
        required: [{ name: "不存在的干员", skill: 1, requirements: { elite: 2, level: 90 } }],
        groups: [],
    }];
    app.elements.importInput.value = JSON.stringify([
        { name: "不存在的干员", elite: 2, level: 90, skill1: 7 },
    ]);
    // 名称在 meta 中查不到 charId，但导入本身不报错
    expect(() => app.handleImport()).not.toThrow();
    const row = app.state.result.rows[0];
    expect(row.costBreakdown).toBeNull();
    // 行复选框：costBreakdown === undefined 才不渲染；此处为 null 仍渲染复选框
    expect(app.elements.trainingTable.innerHTML).toContain("material-select");
});

test("材料行同分按干员名排序：排序比较实际执行", async () => {
    const app = await initApp({ fetchImpl: makeFetchImpl({ serveCost: true }) });
    // 两名3星干员在同一份作业中要求相同（精一），聚合后分数一致
    app.state.assignments = [{
        id: 1,
        uploadTime: new Date().toISOString(),
        required: [
            { name: "泡普卡", skill: 1, requirements: { elite: 1 } },
            { name: "月见夜", skill: 1, requirements: { elite: 1 } },
        ],
        groups: [],
    }];
    app.elements.importInput.value = JSON.stringify([
        { charId: "char_low", name: "泡普卡", elite: 0, level: 1, skill1: 1 },
        { charId: "char_low2", name: "月见夜", elite: 0, level: 1, skill1: 1 },
    ]);
    app.handleImport();
    const rows = app.state.result.rows;
    const pao = rows.find((row) => row.name === "泡普卡");
    const yue = rows.find((row) => row.name === "月见夜");
    // 要求完全一致，分数相同；selectedMaterialRows 按名升序
    expect(pao.score).toBe(yue.score);
    const html = app.elements.materialDetail.innerHTML;
    // 拼音 p 在 y 之前
    expect(html.indexOf("泡普卡")).toBeLessThan(html.indexOf("月见夜"));
});

test("材料区方向复选框控制方向合计", async () => {
    const app = await setupAnalyzedApp();
    const directionInput = app.elements.materialDetail.querySelector(".direction-total-select");
    expect(directionInput.dataset.direction).toBe("evolve");
    directionInput.checked = false;
    directionInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(app.state.directionTotals.evolve).toBe(false);
    // 无关 change 目标忽略
    app.elements.materialDetail.dispatchEvent(new Event("change", { bubbles: true }));
});

test("筛选区变化剪枝勾选并重渲", async () => {
    const app = await setupAnalyzedApp();
    expect(() => app.elements.materialFilters.dispatchEvent(new Event("change", { bubbles: true }))).not.toThrow();
});

test("全部计入在无结果时直接返回，有结果时勾选当前筛选行", async () => {
    const empty = await initApp({ fetchImpl: makeFetchImpl() });
    empty.elements.materialSelectAll.dispatchEvent(new Event("click", { bubbles: true }));
    expect(empty.state.materialSelection).toBeNull();

    const app = await setupAnalyzedApp();
    // 先清空，再全部计入
    app.elements.materialClear.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.state.materialSelection.size).toBe(0);
    app.elements.materialSelectAll.dispatchEvent(new Event("click", { bubbles: true }));
    expect(app.state.materialSelection.has("阿米娅")).toBe(true);
});

// buildDom 是手写的，无法发现 index.html 与 app.js 的元素契约漂移；
// 这里直接加载真实页面，确保线上标记能满足 collectElements 的全部 id
test("index.html markup satisfies the app element contract", async () => {
    // import.meta.url 在 vitest 的 jsdom 环境下是 http 形式，用工作目录定位仓库里的 index.html
    const html = await readFile(resolve(process.cwd(), "index.html"), "utf8");
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    const app = await initApp({ fetchImpl: makeFetchImpl() });
    expect(app.elements.introDialog).toBeInstanceOf(HTMLDialogElement);
    expect(app.elements.introDialog.hasAttribute("open")).toBe(true);
    expect(app.elements.introDialog.textContent).toContain("仅近6个月作业");
    expect(app.elements.introDialog.textContent).toContain("标准练度");
    expect(app.elements.introCloseButton.textContent).toContain("我知道了");
    // 导出培养计划按钮与手动复制兜底弹窗的标记契约
    expect(app.elements.exportPlanButton.textContent).toContain("导出培养计划");
    expect(app.elements.planCopyTextarea.readOnly).toBe(true);
    expect(app.elements.planCopyCloseButton.textContent).toContain("我知道了");
    expect(app.elements.planDoneDialog.textContent).toContain("培养计划已复制");
});
