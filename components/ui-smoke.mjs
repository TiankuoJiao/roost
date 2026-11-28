import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

// UI contract fixtures: every API call is intercepted; no model or external tool runs.
const origin = process.env.ROOST_UI_ORIGIN || "http://127.0.0.1:3190";
const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
const createdAt = "2026-11-11T15:00:00.000Z";
const entity = (id) => ({
  id,
  ownerId: "fixture-owner",
  createdAt,
  updatedAt: createdAt,
});
const agents = [
  {
    ...entity("agent-calendar"),
    name: "知时",
    slug: "calendar",
    role: "日程与任务安排",
    instructions: "安排日程",
    color: "sage",
    enabled: true,
    tools: ["calendar.list", "calendar.create"],
  },
  {
    ...entity("agent-files"),
    name: "阿卷",
    slug: "files",
    role: "文件整理与交付",
    instructions: "整理文件",
    color: "apricot",
    enabled: true,
    tools: ["file.list", "file.read"],
  },
  {
    ...entity("agent-research"),
    name: "远见",
    slug: "research",
    role: "调研与来源核对",
    instructions: "调研资料",
    color: "lavender",
    enabled: true,
    tools: ["browser.open", "browser.snapshot"],
  },
];
const room = {
  ...entity("room-1"),
  name: "我的日常工作",
  agentIds: agents.map((a) => a.id),
  archived: false,
};
const data = {
  authenticated: true,
  agents,
  rooms: [room],
  tasks: [],
  approvals: [],
  memories: [],
  calendar: [],
  evaluations: [],
  settings: {
    model: "fixture-model",
    baseUrl: "https://example.invalid/v1",
    hasApiKey: false,
  },
  health: {
    model: false,
    database: "fixture",
    redis: false,
    workflow: false,
    sandbox: false,
    details: ["界面测试使用隔离数据，不会执行真实任务。"],
  },
  metrics: { completedTasks: 0, manualMinutesSaved: null },
};
const messages = [];
const requests = [];
const decisions = [];
let rejectFirst = true;
const task = {
  ...entity("task-1"),
  roomId: room.id,
  requestId: "",
  prompt: "",
  status: "waiting_approval",
  stack: [{ agentId: agents[1].id, assignment: "整理文件" }],
  turns: 1,
  maxTurns: 32,
  cancelRequested: false,
  evaluation: false,
};
const approval = {
  ...entity("approval-1"),
  taskId: task.id,
  roomId: room.id,
  agentId: agents[1].id,
  action: {
    id: "action-1",
    name: "file.delete",
    args: { path: "sample-copy.txt" },
    agentId: agents[1].id,
  },
  fingerprint: "fixture",
  reason: "删除这份文件前，请确认目标。",
  status: "pending",
};
let browser;
try {
  browser = await chromium.launch({ headless: true });
} catch {
  browser = await chromium.launch({ headless: true, channel: "msedge" });
}
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/api/**", async (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(base, "");
  const method = request.method();
  const json = (body, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  if (path === "/api/bootstrap") return json(data);
  if (path === `/api/rooms/${room.id}/messages` && method === "GET")
    return json(messages);
  if (path === `/api/rooms/${room.id}/messages` && method === "POST") {
    const body = request.postDataJSON();
    requests.push(body);
    if (rejectFirst) {
      rejectFirst = false;
      return json({ error: "测试连接中断，请重试。" }, 503);
    }
    task.requestId = body.requestId;
    task.prompt = body.content;
    data.tasks = [task];
    data.approvals = [approval];
    const message = {
      ...entity("message-1"),
      roomId: room.id,
      role: "user",
      content: body.content,
      taskId: task.id,
    };
    messages.push(message);
    return json({ task, message });
  }
  if (path === `/api/tasks/${task.id}`)
    return json({
      task,
      events: [
        {
          ...entity("event-1"),
          taskId: task.id,
          roomId: room.id,
          agentId: agents[1].id,
          sequence: 1,
          type: "approval",
          summary: "整理文件前确认删除副本",
          data: { path: "sample-copy.txt" },
        },
      ],
    });
  if (path === `/api/approvals/${approval.id}` && method === "POST") {
    decisions.push(request.postDataJSON());
    approval.status = "approved";
    data.approvals = [];
    task.status = "running";
    return json(approval);
  }
  if (path === "/api/memories") return json([]);
  if (path === "/api/grants") return json([]);
  if (path === "/api/mcp") return json([]);
  if (path === "/api/files")
    return json({
      files: [
        {
          name: "调研资料.txt",
          path: "调研资料.txt",
          size: 420,
          isDirectory: false,
        },
      ],
      artifacts: [],
    });
  if (path === "/api/calendar") return json([]);
  if (path === "/api/evaluations") return json([]);
  return json({ error: `未定义的 UI fixture: ${method} ${path}` }, 404);
});

try {
  await page.goto(`${origin}${base}`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "这次，我们一起做什么？" }).waitFor();
  await mkdir(".data/ui-check", { recursive: true });
  await page.screenshot({ path: ".data/ui-check/desktop.png", fullPage: true });
  const textarea = page.getByRole("textbox", { name: "发送给助手的消息" });
  await textarea.fill("@阿卷 整理工作空间中的文件");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await page.getByText("测试连接中断，请重试。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "重新确认", exact: true }).click();
  await page.getByText("这一步需要你确认", { exact: true }).waitFor();
  assert.equal(requests.length, 2);
  assert.equal(
    requests[0].requestId,
    requests[1].requestId,
    "An uncertain send must preserve the request ID",
  );
  await page.locator('select[id^="scope-"]').selectOption("session");
  await page.getByRole("button", { name: "允许执行", exact: true }).click();
  await page.waitForTimeout(100);
  assert.equal(decisions[0].scope, "session");
  const nav = page.getByRole("navigation", { name: "主要导航" });
  for (const [label, heading] of [
    ["任务", "任务"],
    ["记忆与技能", "记忆与技能"],
    ["文件", "文件"],
    ["日程", "日程"],
    ["评测", "评测"],
  ]) {
    await nav.getByRole("button", { name: new RegExp("^" + label) }).click();
    await page
      .getByRole("heading", { name: heading, exact: true, level: 1 })
      .waitFor();
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByRole("heading", { name: "设置", exact: true, level: 1 })
    .waitFor();
  await nav.getByRole("button", { name: "会话", exact: true }).click();
  await page.getByRole("button", { name: "会话成员", exact: true }).click();
  await page.getByRole("button", { name: "创建助手", exact: true }).click();
  await page
    .getByLabel("工作说明", { exact: true })
    .fill("先检查资料，再整理结果。");
  assert.equal(
    await page
      .locator("textarea")
      .filter({ visible: true })
      .last()
      .inputValue(),
    "先检查资料，再整理结果。",
  );
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  await page.screenshot({
    path: ".data/ui-check/mobile-chat.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "Mobile layout overflow",
  );
  await page.getByRole("button", { name: "打开导航", exact: true }).click();
  await nav.getByRole("button", { name: "文件", exact: true }).click();
  await page.getByText("调研资料.txt", { exact: true }).first().waitFor();
  await page.waitForTimeout(350);
  await page.screenshot({
    path: ".data/ui-check/mobile-files.png",
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "Mobile files overflow",
  );
  assert.deepEqual(errors, [], "Browser errors");
  console.log(
    JSON.stringify(
      {
        status: "passed",
        mode: "isolated UI fixture",
        checks: [
          "desktop navigation",
          "send retry requestId",
          "approval scope",
          "modal focus",
          "mobile layout",
          "browser errors",
        ],
        screenshots: ["desktop.png", "mobile-chat.png", "mobile-files.png"],
      },
      null,
      2,
    ),
  );
} finally {
  await context.close();
  await browser.close();
}
