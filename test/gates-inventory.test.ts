import { describe, expect, it } from "vitest";
import { added, formatInventory, lost, parseInventory, routeItems, testItems, uiItems } from "../gates/inventory.ts";

const report = {
  testResults: [
    {
      name: "/root/test/a.test.ts",
      assertionResults: [
        { ancestorTitles: ["Scheduler"], title: "publishes once", status: "passed" },
        { ancestorTitles: [], title: "top level", status: "passed" },
        { ancestorTitles: ["Scheduler", "edges"], title: "breaks", status: "failed" },
        { ancestorTitles: [], title: "later", status: "skipped" },
      ],
    },
  ],
};

describe("testItems", () => {
  it("names each test by its file under the root and its titles, and keeps the ones that did not pass apart", () => {
    expect(testItems(report, "/root")).toEqual({
      passed: ["test: test/a.test.ts › Scheduler › publishes once", "test: test/a.test.ts › top level"],
      notPassed: ["test: test/a.test.ts › Scheduler › edges › breaks", "test: test/a.test.ts › later"],
    });
  });
});

describe("routeItems", () => {
  it("lists every method of every route and skips middleware", () => {
    const stack = [
      { name: "query" },
      { route: { path: "/api/status", methods: { get: true } } },
      { route: { path: "/api/schedule/:id", methods: { delete: true, put: true } } },
    ];
    expect(routeItems(stack)).toEqual(["route: GET /api/status", "route: DELETE /api/schedule/:id", "route: PUT /api/schedule/:id"]);
  });
});

describe("uiItems", () => {
  it("lists the pages and the analytics views the front end can open", () => {
    const js = [
      'const ANALYTICS_VIEWS = { growth: growthView, "reels-ai": reelsAiView };',
      "function x() {}",
      "const PAGES = { overview: overviewPage, comments: inboxPage };",
    ].join("\n");
    expect(uiItems(js)).toEqual(["page: overview", "page: comments", "view: growth", "view: reels-ai"]);
  });

  it("fails loudly when the front end no longer declares its pages, instead of listing nothing", () => {
    expect(() => uiItems("const ANALYTICS_VIEWS = { growth: g };")).toThrow("PAGES");
    expect(() => uiItems("const PAGES = { overview: o };")).toThrow("ANALYTICS_VIEWS");
  });
});

describe("lost and added", () => {
  const before = ["route: GET /a", "page: x", "test: t › one"];

  it("reports what the baseline had and the app no longer has, except what was retired", () => {
    expect(lost(before, ["page: x"], new Set(["test: t › one"]))).toEqual(["route: GET /a"]);
    expect(lost(before, [...before, "page: y"], new Set())).toEqual([]);
  });

  it("reports what is new since the baseline", () => {
    expect(added(before, ["page: y", ...before, "page: z"])).toEqual(["page: y", "page: z"]);
    expect(added(before, before)).toEqual([]);
  });
});

describe("inventory file", () => {
  it("writes sorted unique lines under a comment and reads them back without comments or blank lines", () => {
    const text = formatInventory(["test: b", "page: a", "test: b"]);
    expect(text.startsWith("# ")).toBe(true);
    expect(text.endsWith("page: a\ntest: b\n")).toBe(true);
    expect(parseInventory(text)).toEqual(["page: a", "test: b"]);
    expect(parseInventory("\n  page: a  \n# note\n\nroute: GET /x\n")).toEqual(["page: a", "route: GET /x"]);
  });
});
