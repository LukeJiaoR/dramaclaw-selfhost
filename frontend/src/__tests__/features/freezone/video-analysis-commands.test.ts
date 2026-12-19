// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { beforeEach, describe, expect, it, vi } from "vitest";
import { submitFreezoneAnalyzeVideoStory, submitFreezoneVideoBreakdown } from "@/api/ops";
import { awaitTaskCompletion, type TaskState } from "@/api/tasks";
import { canvasNodeRect } from "@/features/canvas/application/canvasLayout";
import { CANVAS_NODE_TYPES, type CanvasNode } from "@/features/canvas/domain/canvasNodes";
import {
  applyCanvasChatCommandsAsync, CANVAS_CHAT_COMMANDS_SCHEMA_VERSION,
} from "@/features/freezone/canvasChatCommands";
import { useCanvasStore } from "@/stores/canvasStore";

vi.mock("@/api/ops", async (load) => ({
  ...await load<typeof import("@/api/ops")>(),
  submitFreezoneAnalyzeVideoStory: vi.fn(),
  submitFreezoneVideoBreakdown: vi.fn(),
}));
vi.mock("@/api/tasks", async (load) => ({
  ...await load<typeof import("@/api/tasks")>(),
  awaitTaskCompletion: vi.fn(),
}));

const video = {
  id: "source",
  type: CANVAS_NODE_TYPES.video,
  position: { x: 0, y: 0 },
  data: { videoUrl: "/static/project/source.mp4", durationMs: 8000 },
} as CanvasNode;

function runAction(action: string, parameters?: Record<string, unknown>, nodeId = video.id) {
  return applyCanvasChatCommandsAsync([{
    schema_version: CANVAS_CHAT_COMMANDS_SCHEMA_VERSION,
    commands: [{ type: "run_node_action", node_id: nodeId, action, parameters }],
  }], { projectId: "project" });
}

const nodeById = (id: string) => useCanvasStore.getState().nodes.find((node) => node.id === id);

function completedTask(result: TaskState["result"]): TaskState {
  return {
    task_key: "test-task", task_type: "test", username: "user", project: "project",
    episode: 0, status: "completed", result,
  };
}

describe("chat video analysis without a mounted toolbar", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useCanvasStore.getState().setCanvasData([video], []);
  });

  it("submits plot analysis and fills the connected video story table", async () => {
    vi.mocked(submitFreezoneAnalyzeVideoStory).mockResolvedValue({
      task_key: "story-task", job_id: "story-job", task_type: "freezone_video_story",
    });
    vi.mocked(awaitTaskCompletion).mockResolvedValue(completedTask({
      rows: [{ shotNumber: 1, narrative: "车到站了", shotSize: "全景" }],
    }));

    const receipt = await runAction("run_video_analyze_story");
    const [storyNodeId] = receipt.createdNodeIds;
    expect(receipt.errors).toEqual([]);
    expect(receipt.commandResults[0]).toMatchObject({
      createdNodeId: storyNodeId, output: { started: true, task_key: "story-task" },
    });
    expect(submitFreezoneAnalyzeVideoStory).toHaveBeenCalledWith("project", {
      videoUrl: video.data.videoUrl, durationSec: 8,
    });
    expect(useCanvasStore.getState().edges).toEqual([
      expect.objectContaining({ source: video.id, target: storyNodeId }),
    ]);
    expect(nodeById(storyNodeId)?.data).toMatchObject({
      isAnalyzing: false, rows: [expect.objectContaining({ narrative: "车到站了" })],
    });
  });

  it("creates a connected breakdown node without submitting any task when asked to set it up", async () => {
    const receipt = await runAction("run_video_breakdown", { dimensions: ["storyboard"] });
    const [id] = receipt.createdNodeIds;
    expect(receipt.errors).toEqual([]);
    expect(receipt.commandResults[0].output).toEqual({ started: false });
    expect(nodeById(id)?.data).toMatchObject({ dimensions: ["storyboard"] });
    expect(submitFreezoneVideoBreakdown).not.toHaveBeenCalled();
  });

  it("submits a storyboard-only breakdown and lands its images in a free area", async () => {
    const obstacle = {
      id: "keep", type: CANVAS_NODE_TYPES.textAnnotation, position: { x: 1080, y: 0 },
      width: 600, height: 450, data: { content: "Existing card" },
    } as CanvasNode;
    useCanvasStore.getState().setCanvasData([video, obstacle], []);
    vi.mocked(submitFreezoneVideoBreakdown).mockResolvedValue({
      task_key: "breakdown-task", job_id: "breakdown-job", task_type: "freezone_video_breakdown",
    });
    vi.mocked(awaitTaskCompletion).mockResolvedValue(completedTask({
      storyboard: { groups: [{ shots: [{ image_url: "/static/shot.png" }] }] },
    }));
    const receipt = await runAction("run_video_breakdown", {
      dimensions: ["storyboard"], auto_start: true,
    });
    expect(receipt.errors).toEqual([]);
    expect(receipt.commandResults[0].output).toMatchObject({
      started: true, task_key: "breakdown-task",
    });
    expect(submitFreezoneVideoBreakdown).toHaveBeenCalledWith("project", {
      videoUrl: video.data.videoUrl, dimensions: ["storyboard"],
    });
    const group = useCanvasStore.getState().nodes.find((node) => node.type === CANVAS_NODE_TYPES.group);
    expect(group).toBeDefined();
    const box = canvasNodeRect(group!);
    const fixed = canvasNodeRect(obstacle);
    expect(box.x >= fixed.x + fixed.width || box.y >= fixed.y + fixed.height
      || box.x + box.width <= fixed.x || box.y + box.height <= fixed.y).toBe(true);
    expect(nodeById(obstacle.id)?.position).toEqual(obstacle.position);
    expect(useCanvasStore.getState().nodes.find((node) => node.parentId === group?.id)?.data.imageUrl)
      .toBe("/static/shot.png");
    expect(nodeById(receipt.createdNodeIds[0])?.data.isBreakingDown).toBe(false);
  });

  it("reports a rejected task and preserves the resulting node for a retry", async () => {
    vi.mocked(submitFreezoneVideoBreakdown).mockRejectedValue(new Error("服务拒绝"));
    const receipt = await runAction("run_video_breakdown", { auto_start: true });
    expect(receipt.commandResults[0]).toMatchObject({ status: "error", error: "服务拒绝" });
    expect(nodeById(receipt.createdNodeIds[0])?.data).toMatchObject({
      isBreakingDown: false, breakdownError: "服务拒绝",
    });
  });
});
