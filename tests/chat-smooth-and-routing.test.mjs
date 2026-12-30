import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ────────────────────────────────────────────────────────────────
   1. Load chat-render-helpers.js into a sandbox via node:vm
   ──────────────────────────────────────────────────────────────── */
let helpers;

before(() => {
  const code = readFileSync(
    path.resolve(__dirname, "../public/chat-render-helpers.js"),
    "utf8"
  );
  const sandbox = { globalThis: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  helpers = sandbox.globalThis.TunLinkChatRender;
  assert.ok(helpers, "TunLinkChatRender must be exported on globalThis");
});

/* ────────────────────────────────────────────────────────────────
   2. Import orchestrator index.mjs (ESM)
   ──────────────────────────────────────────────────────────────── */
const {
  classifyChatIntent,
  resolvePreferredBrainLead,
  formatLiveSwarmStatusReply,
} = await import(path.resolve(__dirname, "../src/orchestrator/index.mjs"));

/* ═══════════════════════════════════════════════════════════════
   GROUP A – Smart Auto-Scroll Threshold
   ═══════════════════════════════════════════════════════════════ */
describe("Smart auto-scroll threshold", () => {
  it("SMART_SCROLL_THRESHOLD_PX === 120", () => {
    assert.equal(helpers.SMART_SCROLL_THRESHOLD_PX, 120);
  });

  it("isNearBottom returns true when scrollHeight <= clientHeight", () => {
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 200, scrollTop: 0, clientHeight: 300 }),
      true
    );
  });

  it("isNearBottom returns true when scrollHeight === clientHeight", () => {
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 500, scrollTop: 0, clientHeight: 500 }),
      true
    );
  });

  it("isNearBottom – gap exactly 0 (at bottom)", () => {
    // scrollHeight - scrollTop - clientHeight = 600 - 400 - 200 = 0
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 400, clientHeight: 200 }),
      true
    );
  });

  it("isNearBottom – gap 119 (within threshold)", () => {
    // 600 - 281 - 200 = 119
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 281, clientHeight: 200 }),
      true
    );
  });

  it("isNearBottom – gap exactly 120 (at threshold boundary)", () => {
    // 600 - 280 - 200 = 120
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 280, clientHeight: 200 }),
      true
    );
  });

  it("isNearBottom – gap 121 (just outside threshold)", () => {
    // 600 - 279 - 200 = 121
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 279, clientHeight: 200 }),
      false
    );
  });

  it("isNearBottom – gap 300 (far from bottom)", () => {
    // 600 - 100 - 200 = 300
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 100, clientHeight: 200 }),
      false
    );
  });

  it("isNearBottom respects custom thresholdPx", () => {
    // 600 - 290 - 200 = 110
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 290, clientHeight: 200 }, 100),
      false
    );
    assert.equal(
      helpers.isNearBottom({ scrollHeight: 600, scrollTop: 290, clientHeight: 200 }, 200),
      true
    );
  });

  it("computeShouldAutoScroll – near bottom, no user action → true", () => {
    // gap = 0
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 400,
        clientHeight: 200,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – far from bottom → false", () => {
    // gap = 300
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 100,
        clientHeight: 200,
      }),
      false
    );
  });

  it("computeShouldAutoScroll – userJustSent=true → always true", () => {
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 0,
        clientHeight: 200,
        userJustSent: true,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – initialLoad=true → always true", () => {
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 0,
        clientHeight: 200,
        initialLoad: true,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – userJustSent overrides far-from-bottom", () => {
    // gap = 300, but userJustSent forces true
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 100,
        clientHeight: 200,
        userJustSent: true,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – initialLoad overrides far-from-bottom", () => {
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 100,
        clientHeight: 200,
        initialLoad: true,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – gap 120 boundary → true", () => {
    // 600 - 280 - 200 = 120
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 280,
        clientHeight: 200,
      }),
      true
    );
  });

  it("computeShouldAutoScroll – gap 121 → false", () => {
    // 600 - 279 - 200 = 121
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 279,
        clientHeight: 200,
      }),
      false
    );
  });

  it("computeShouldAutoScroll – custom thresholdPx respected", () => {
    // gap = 110
    assert.equal(
      helpers.computeShouldAutoScroll({
        scrollHeight: 600,
        scrollTop: 290,
        clientHeight: 200,
        thresholdPx: 100,
      }),
      false
    );
  });
});

/* ═══════════════════════════════════════════════════════════════
   GROUP B – Incremental DOM Key Check (computeMessageRenderKey)
   ═══════════════════════════════════════════════════════════════ */
describe("Incremental DOM key check", () => {
  it("computeMessageRenderKey returns a string", () => {
    const key = helpers.computeMessageRenderKey({ id: "m1", content: "hello" });
    assert.equal(typeof key, "string");
    assert.ok(key.length > 0);
  });

  it("same message + job + uiState → same key", () => {
    const msg = { id: "m1", text: "hi" };
    const job = { id: "j1", status: "done" };
    const ui = { isExpanded: true };
    const k1 = helpers.computeMessageRenderKey(msg, job, ui);
    const k2 = helpers.computeMessageRenderKey(msg, job, ui);
    assert.equal(k1, k2);
  });

  it("different message id → different key", () => {
    const k1 = helpers.computeMessageRenderKey({ id: "a", text: "x" });
    const k2 = helpers.computeMessageRenderKey({ id: "b", text: "x" });
    assert.notEqual(k1, k2);
  });

  it("different text → different key", () => {
    const k1 = helpers.computeMessageRenderKey({ id: "a", text: "x" });
    const k2 = helpers.computeMessageRenderKey({ id: "a", text: "y" });
    assert.notEqual(k1, k2);
  });

  it("different job → different key", () => {
    const msg = { id: "a", text: "x" };
    const k1 = helpers.computeMessageRenderKey(msg, { id: "j1" });
    const k2 = helpers.computeMessageRenderKey(msg, { id: "j2" });
    assert.notEqual(k1, k2);
  });

  it("different uiState → different key", () => {
    const msg = { id: "a", text: "x" };
    const k1 = helpers.computeMessageRenderKey(msg, null, { isExpanded: true });
    const k2 = helpers.computeMessageRenderKey(msg, null, { isExpanded: false });
    assert.notEqual(k1, k2);
  });

  it("default job=null and uiState={} produce stable key", () => {
    const msg = { id: "m", text: "c" };
    const k1 = helpers.computeMessageRenderKey(msg);
    const k2 = helpers.computeMessageRenderKey(msg, null, {});
    assert.equal(k1, k2);
  });
});

/* ═══════════════════════════════════════════════════════════════
   GROUP C – Ordered List Markdown Rendering
   ═══════════════════════════════════════════════════════════════ */
describe("Ordered list markdown rendering", () => {
  it("contiguous list 1-4 renders as single <ol> with 4 <li>", () => {
    const result = helpers.renderOrderedSafeMarkdown("1. A\n2. B\n3. C\n4. D");
    // Must contain <ol> (not <ol start="1">, since start=1 is default)
    assert.ok(result.includes("<ol"), "Should contain <ol>");
    assert.ok(result.includes("A"));
    assert.ok(result.includes("B"));
    assert.ok(result.includes("C"));
    assert.ok(result.includes("D"));
    // Count <li> occurrences
    const liMatches = result.match(/<li>/g) || [];
    assert.equal(liMatches.length, 4, "Should have 4 <li> items");
  });

  it("blank-line-separated list 1-4 still renders as single <ol>", () => {
    const result = helpers.renderOrderedSafeMarkdown("1. A\n\n2. B\n\n3. C\n\n4. D");
    assert.ok(result.includes("<ol"), "Should contain <ol>");
    const liMatches = result.match(/<li>/g) || [];
    assert.equal(liMatches.length, 4, "Should have 4 <li> items");
  });

  it("list starting at 3 renders <ol start=\"3\">", () => {
    const result = helpers.renderOrderedSafeMarkdown("3. C\n4. D");
    assert.ok(result.includes('start="3"'), 'Should contain start="3"');
    const liMatches = result.match(/<li>/g) || [];
    assert.equal(liMatches.length, 2, "Should have 2 <li> items");
  });

  it("interrupted list produces second <ol> with start=\"3\"", () => {
    const result = helpers.renderOrderedSafeMarkdown(
      "1. A\n2. B\n\nĐoạn giữa\n\n3. C\n4. D"
    );
    // Should have two <ol> tags
    const olMatches = result.match(/<ol/g) || [];
    assert.ok(olMatches.length >= 2, "Should have at least 2 <ol> tags");
    // Second <ol> should have start="3"
    assert.ok(result.includes('start="3"'), 'Should contain start="3"');
    // All items present
    assert.ok(result.includes("A"));
    assert.ok(result.includes("B"));
    assert.ok(result.includes("C"));
    assert.ok(result.includes("D"));
  });

  it("single item list renders correctly", () => {
    const result = helpers.renderOrderedSafeMarkdown("1. Only");
    assert.ok(result.includes("<ol"), "Should contain <ol>");
    assert.ok(result.includes("Only"));
  });
});

/* ═══════════════════════════════════════════════════════════════
   GROUP D – Chat Intent Routing & Brain Selection
   ═══════════════════════════════════════════════════════════════ */
describe("Chat intent routing", () => {
  it('classifyChatIntent("máy nào đang làm việc") → swarm_status, shouldSkipPlanner=true', () => {
    const r = classifyChatIntent("máy nào đang làm việc");
    assert.equal(r.kind, "swarm_status");
    assert.equal(r.shouldSkipPlanner, true);
  });

  it('classifyChatIntent("swarm có bận không") → swarm_status, shouldSkipPlanner=true', () => {
    const r = classifyChatIntent("swarm có bận không");
    assert.equal(r.kind, "swarm_status");
    assert.equal(r.shouldSkipPlanner, true);
  });

  it('classifyChatIntent("biết anh thích gì ko") → direct_chat, shouldSkipPlanner=true', () => {
    const r = classifyChatIntent("biết anh thích gì ko");
    assert.equal(r.kind, "direct_chat");
    assert.equal(r.shouldSkipPlanner, true);
  });

  it('classifyChatIntent("chào em") → direct_chat, shouldSkipPlanner=true', () => {
    const r = classifyChatIntent("chào em");
    assert.equal(r.kind, "direct_chat");
    assert.equal(r.shouldSkipPlanner, true);
  });

  it('classifyChatIntent("sửa file src/app.js và chạy test") → multi_step_swarm, shouldSkipPlanner=false', () => {
    const r = classifyChatIntent("sửa file src/app.js và chạy test");
    assert.equal(r.kind, "multi_step_swarm");
    assert.equal(r.shouldSkipPlanner, false);
  });

  it('classifyChatIntent("chia việc chạy song song") → multi_step_swarm, shouldSkipPlanner=false', () => {
    const r = classifyChatIntent("chia việc chạy song song");
    assert.equal(r.kind, "multi_step_swarm");
    assert.equal(r.shouldSkipPlanner, false);
  });

  it("classifyChatIntent returns preferOrchestratorBrain field", () => {
    const r = classifyChatIntent("chào em");
    assert.ok("preferOrchestratorBrain" in r, "Should have preferOrchestratorBrain");
  });

  it("classifyChatIntent respects mode option", () => {
    const r = classifyChatIntent("sửa file và chạy test", { mode: "auto" });
    assert.ok(["swarm_status", "direct_chat", "multi_step_swarm"].includes(r.kind));
  });

  it("classifyChatIntent respects hasAttachments option", () => {
    const r = classifyChatIntent("nhìn ảnh này", { hasAttachments: true });
    assert.ok(r.kind, "Should return a kind");
  });
});

describe("Brain selection (resolvePreferredBrainLead)", () => {
  const strongBrain = {
    node_id: "node-mac-1",
    display_name: "Mac Mini",
    engine: "splash",
    model: "mlx-community/Qwen4-35B-A3B-4bit",
  };

  const roster = [
    {
      nodeId: "node-mac-1",
      nodeName: "Mac Mini",
      platform: "darwin",
      online: true,
      splashAvailable: true,
      splashModels: ["mlx-community/Qwen4-35B-A3B-4bit"],
      ollamaAvailable: false,
      models: [],
    },
    {
      nodeId: "node-weak-1",
      nodeName: "Weak Node 1",
      platform: "linux",
      online: true,
      ollamaAvailable: true,
      activeModel: "qwen2.5:3b",
      models: ["qwen2.5:3b"],
    },
    {
      nodeId: "node-weak-2",
      nodeName: "Weak Node 2",
      platform: "linux",
      online: true,
      ollamaAvailable: true,
      activeModel: "qwen2.5-coder:7b",
      models: ["qwen2.5-coder:7b"],
    },
  ];

  it("selects the strong orchestrator brain (Qwen4-35B-A3B) over weak nodes", () => {
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster,
    });
    assert.ok(r.leadAi, "Should have a leadAi");
    assert.equal(r.leadAi.nodeId, "node-mac-1");
    assert.equal(r.leadAi.nodeName, "Mac Mini");
    assert.equal(r.leadAi.engine, "splash");
    assert.equal(r.leadAi.model, "mlx-community/Qwen4-35B-A3B-4bit");
    assert.equal(r.isBrain, true);
  });

  it("does NOT fall back to 3b/7b when strong brain is available", () => {
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster,
    });
    assert.notEqual(r.leadAi.model, "qwen2.5:3b");
    assert.notEqual(r.leadAi.model, "qwen2.5-coder:7b");
  });

  it("explicitPin=true → leadAi: null, isBrain: false", () => {
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster,
      explicitPin: true,
    });
    assert.equal(r.leadAi, null);
    assert.equal(r.isBrain, false);
  });

  it("returns reason field", () => {
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster,
    });
    assert.ok(typeof r.reason === "string", "reason should be a string");
  });

  it("fallback to strongest model when orchestratorBrain is offline", () => {
    const offlineRoster = roster.map((n) =>
      n.nodeId === "node-mac-1" ? { ...n, online: false } : n
    );
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster: offlineRoster,
    });
    assert.ok(r.leadAi, "Should have a leadAi");
    assert.equal(r.leadAi.model, "qwen2.5-coder:7b");
  });

  it("only picks 3b when no strong model is available", () => {
    const weakOnlyRoster = [
      {
        nodeId: "node-weak-1",
        nodeName: "Weak Node 1",
        platform: "linux",
        online: true,
        ollamaAvailable: true,
        activeModel: "qwen2.5:3b",
        models: ["qwen2.5:3b"],
      },
    ];
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster: weakOnlyRoster,
    });
    assert.ok(r.leadAi, "Should have a leadAi");
    assert.equal(r.leadAi.model, "qwen2.5:3b");
  });

  it("needsVision=true routes to vision-capable node when brain has no vision model", () => {
    const r = resolvePreferredBrainLead({
      orchestratorBrain: strongBrain,
      roster: [
        ...roster,
        {
          nodeId: "node-vis-1",
          nodeName: "Vision Node",
          platform: "linux",
          online: true,
          ollamaAvailable: true,
          activeModel: "qwen2.5-vl:7b",
          models: ["qwen2.5-vl:7b"],
        },
      ],
      needsVision: true,
    });
    assert.ok(r.leadAi, "Should have a leadAi");
    assert.equal(r.leadAi.nodeId, "node-vis-1");
  });
});

describe("formatLiveSwarmStatusReply", () => {
  it("returns a string with online count and brain info", () => {
    const roster = [
      {
        nodeId: "node-mac-1",
        nodeName: "Mac Mini",
        online: true,
        splashModels: ["mlx-community/Qwen4-35B-A3B-4bit"],
      },
      {
        nodeId: "node-2",
        nodeName: "Node 2",
        online: true,
        models: ["qwen2.5:7b"],
      },
      {
        nodeId: "node-3",
        nodeName: "Node 3",
        online: false,
        models: ["qwen2.5:3b"],
      },
    ];
    const orchestratorBrain = {
      node_id: "node-mac-1",
      display_name: "Mac Mini",
      engine: "splash",
      model: "mlx-community/Qwen4-35B-A3B-4bit",
    };
    const result = formatLiveSwarmStatusReply({
      roster,
      matrixSnapshot: { activeFlows: [] },
      activeJobs: [],
      orchestratorBrain,
    });
    assert.equal(typeof result, "string");
    assert.ok(result.includes("2/3"), "Should mention 2/3 online machines");
    assert.ok(result.includes("Mac Mini"), "Should mention Mac Mini brain");
    assert.ok(result.includes("Node 2"), "Should mention idle Node 2");
  });

  it("mentions busy and idle machines", () => {
    const roster = [
      {
        nodeId: "node-mac-1",
        nodeName: "Mac Mini",
        online: true,
        splashModels: ["mlx-community/Qwen4-35B-A3B-4bit"],
      },
      {
        nodeId: "node-2",
        nodeName: "Node 2",
        online: true,
        models: ["qwen2.5:7b"],
      },
    ];
    const orchestratorBrain = {
      node_id: "node-mac-1",
      display_name: "Mac Mini",
      engine: "splash",
      model: "mlx-community/Qwen4-35B-A3B-4bit",
    };
    const result = formatLiveSwarmStatusReply({
      roster,
      matrixSnapshot: {
        activeFlows: [
          { toNodeId: "node-mac-1", actionLabel: "Đang suy luận", model: "Qwen4-35B-A3B", liveDurationMs: 4200 },
        ],
      },
      activeJobs: [
        { leadAi: { nodeId: "node-mac-1" }, planSummary: "Trả lời chat" },
      ],
      orchestratorBrain,
    });
    assert.ok(result.includes("1 máy đang làm việc"), "Should report 1 busy machine");
    assert.ok(result.includes("Đang làm việc"), "Should include busy section");
    assert.ok(result.includes("Đang rảnh"), "Should include idle section");
    assert.ok(result.includes("Node 2"), "Should list Node 2 as idle");
  });

  it("handles empty roster gracefully", () => {
    const result = formatLiveSwarmStatusReply({
      roster: [],
      matrixSnapshot: {},
      activeJobs: [],
      orchestratorBrain: null,
    });
    assert.equal(typeof result, "string");
  });
});

describe("reconcileMessageList incremental DOM", () => {
  function createMockContainer() {
    const children = [];
    const removeChild = (node) => {
      const idx = children.indexOf(node);
      if (idx >= 0) children.splice(idx, 1);
      return node;
    };
    return {
      children,
      appendChild(node) {
        removeChild(node);
        children.push(node);
        return node;
      },
      insertBefore(node, ref) {
        removeChild(node);
        const idx = children.indexOf(ref);
        if (idx >= 0) children.splice(idx, 0, node);
        else children.push(node);
        return node;
      },
      removeChild
    };
  }

  function createMockNode(tag = "div") {
    const attrs = new Map();
    const dataset = {};
    return {
      tag,
      dataset,
      html: "",
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      setAttribute(k, v) { attrs.set(k, String(v)); }
    };
  }

  it("appends new, skips unchanged, updates streaming node in place, and removes stale", () => {
    const container = createMockContainer();
    const placeholder = createMockNode("div");
    container.appendChild(placeholder);

    const createdIds = [];
    const updatedIds = [];
    const createNode = (item) => {
      createdIds.push(item.id);
      const n = createMockNode("div");
      n.html = item.text;
      return n;
    };
    const updateNode = (el, item) => {
      updatedIds.push(item.id);
      el.html = item.text;
    };

    const s1 = helpers.reconcileMessageList(
      container,
      [
        { id: "m1", text: "hello", renderKey: helpers.computeMessageRenderKey({ id: "m1", text: "hello" }) },
        { id: "m2", text: "part 1", renderKey: helpers.computeMessageRenderKey({ id: "m2", text: "part 1" }) }
      ],
      { createNode, updateNode }
    );
    assert.deepEqual({ ...s1 }, { appended: 2, updated: 0, removed: 0, unchanged: 0 });
    assert.equal(container.children.length, 2);
    const m1NodeRef = container.children[0];
    const m2NodeRef = container.children[1];

    // Streaming update on m2 + append m3; m1 must remain untouched
    const s2 = helpers.reconcileMessageList(
      container,
      [
        { id: "m1", text: "hello", renderKey: helpers.computeMessageRenderKey({ id: "m1", text: "hello" }) },
        { id: "m2", text: "part 1 + 2", renderKey: helpers.computeMessageRenderKey({ id: "m2", text: "part 1 + 2" }) },
        { id: "m3", text: "new", renderKey: helpers.computeMessageRenderKey({ id: "m3", text: "new" }) }
      ],
      { createNode, updateNode }
    );
    assert.deepEqual({ ...s2 }, { appended: 1, updated: 1, removed: 0, unchanged: 1 });
    assert.equal(container.children[0], m1NodeRef);
    assert.equal(container.children[1], m2NodeRef);
    assert.equal(m2NodeRef.html, "part 1 + 2");
    assert.deepEqual(updatedIds, ["m2"]);

    // Remove m1
    const s3 = helpers.reconcileMessageList(
      container,
      [
        { id: "m2", text: "part 1 + 2", renderKey: helpers.computeMessageRenderKey({ id: "m2", text: "part 1 + 2" }) },
        { id: "m3", text: "new", renderKey: helpers.computeMessageRenderKey({ id: "m3", text: "new" }) }
      ],
      { createNode, updateNode }
    );
    assert.deepEqual({ ...s3 }, { appended: 0, updated: 0, removed: 1, unchanged: 2 });
    assert.equal(container.children.length, 2);
  });
});
