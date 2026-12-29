import { describe, expect, test } from "nsh/test";
import {
  cleanToolSummary,
  humanizeToolLabel,
  summarizeToolCallsHeader,
} from "../src/utils/toolCallDisplay";

describe("toolCallDisplay", () => {
  test("humanizes Renoise and generic future MCP tool names", () => {
    expect(humanizeToolLabel("mcp__mcp_renoise__list_models", "Renoise · list_models")).toBe(
      "Renoise · 查询可用模型"
    );
    expect(humanizeToolLabel("mcp__mcp_renoise__create_tasks", "Renoise · create_tasks")).toBe(
      "Renoise · 提交生成任务"
    );
    expect(humanizeToolLabel("mcp__mcp_drive__search_documents", "Drive · search_documents")).toBe(
      "Drive · 搜索"
    );
    expect(humanizeToolLabel("mcp__mcp_slack__send_message", "Slack · send_message")).toBe(
      "Slack · 发送"
    );
    expect(humanizeToolLabel("sip_search_knowledge", "检索知识库")).toBe("检索知识库");
  });

  test("strips raw JSON payloads from tool summaries", () => {
    expect(
      cleanToolSummary('{"models":[{"name":"seedance-2.0-byteplus","displayName":"Seedan…', true)
    ).toBe("");
    expect(
      cleanToolSummary('1/1 finished. #1047392 image seedream-5-5: completed {"text":"1/…', true)
    ).toBe("1/1 finished. #1047392 image seedream-5-5: completed");
    expect(cleanToolSummary("已展示交互组件", true)).toBe("已展示交互组件");
    expect(cleanToolSummary('{"error":"bad"}', false)).toBe("调用返回异常");
  });

  test("summarizes collapsed header for single, multi, and failed calls", () => {
    expect(
      summarizeToolCallsHeader([
        { tool: "mcp__mcp_renoise__show_result", label: "Renoise · show_result", ok: true, summary: "已展示交互组件" },
      ]).text
    ).toBe("已通过 Renoise · 展示结果");

    expect(
      summarizeToolCallsHeader([
        { tool: "mcp__mcp_renoise__list_models", label: "Renoise · list_models", ok: true, summary: "" },
        { tool: "mcp__mcp_renoise__create_tasks", label: "Renoise · create_tasks", ok: true, summary: "已展示交互组件" },
        { tool: "mcp__mcp_renoise__wait_tasks", label: "Renoise · wait_tasks", ok: true, summary: "" },
      ]).text
    ).toBe("已完成 3 项操作（Renoise）");

    expect(
      summarizeToolCallsHeader([
        { tool: "mcp__mcp_renoise__search_media", label: "Renoise · search_media", ok: true, summary: "找到 2 条" },
        { tool: "mcp__mcp_renoise__show_result", label: "Renoise · show_result", ok: false, summary: "参数错误" },
      ])
    ).toEqual({
      text: "已完成 1/2 项操作，1 项未成功",
      failedCount: 1,
      total: 2,
    });
  });
});
