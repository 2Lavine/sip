/**
 * [INPUT]: 真实主界面与进程内独立会话。
 * [OUTPUT]: 验证小歪入口、协作按钮、草稿隔离和常用助理返回。
 * [POS]: 无需外部模型，覆盖普通助理未完成首次引导的情况。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { shot } from "./AssistantStudyChecks";

test("小歪单击打开独立对话，切换时保留草稿", async () => {
  using app = await open("./Xiaowai.tsx", {platform:"macos",locale:"zh-CN",width:1320,height:840});
  await app.waitFor("id:sidebar-xiaowai");
  await app.press("id:sidebar-xiaowai");
  await app.waitFor("id:xiaowai-panel");
  expect(app.shows("id:assistant-onboarding-card")).toBe(false);
  await app.waitFor("id:xiaowai-why");
  await app.press("id:xiaowai-why");
  await app.waitFor("id:xiaowai-evidence");
  await shot(app, "xiaowai-match");
  await app.press("id:xiaowai-check-source");
  await app.waitFor("text:有原句依据");
  await app.press("id:xiaowai-cancel");
  await app.type("id:ai-composer-input", "核实这篇的证据");
  await app.waitFor("id:xiaowai-delegate");
  await shot(app, "xiaowai");
  await app.press("id:sidebar-assistant-btn");
  await app.waitUntil(() => !app.shows("id:xiaowai-panel"));
  await app.press("id:sidebar-xiaowai");
  await app.waitFor("id:xiaowai-panel");
  expect(app.value("id:ai-composer-input")).toBe("核实这篇的证据");
  await app.setViewport(460,670);
  await shot(app, "xiaowai-compact");
  await app.press("id:assistant-header-persona-btn");
  await app.waitUntil(() => !app.shows("id:xiaowai-panel"));
});
