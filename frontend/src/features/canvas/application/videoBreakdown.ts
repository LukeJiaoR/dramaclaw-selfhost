// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { submitFreezoneVideoBreakdown, type FreezoneVideoBreakdownResult } from "@/api/ops";
import { awaitTaskCompletion } from "@/api/tasks";
import { readUrl } from "@/lib/url-params";
import { useCanvasStore } from "@/stores/canvasStore";
import {
  CANVAS_NODE_TYPES, isVideoBreakdownNode, isVideoNode, VIDEO_BREAKDOWN_DIMENSIONS, type CanvasNode,
} from "../domain/canvasNodes";
import { upstreamNodesInEdgeOrder } from "../nodes/referenceOrdering";
import { landVideoBreakdownResult } from "./videoBreakdownLanding";

type Translate = (key: string, options?: { index: string }) => string;

function requestedDimensions(value: unknown) {
  return Array.isArray(value)
    ? VIDEO_BREAKDOWN_DIMENSIONS.filter((dimension) => value.includes(dimension))
    : [];
}

export function videoBreakdownSource(nodes: CanvasNode[]) {
  for (const node of nodes) {
    if (isVideoNode(node) && node.data.videoUrl) return node;
  }
  return undefined;
}

/** The source edge lets users change or disconnect the input without stale URL copies. */
export function createVideoBreakdown(sourceId: string, dimensions?: unknown): string {
  const store = useCanvasStore.getState();
  const source = store.nodes.find((node) => node.id === sourceId);
  if (!source || !isVideoNode(source) || !source.data.videoUrl) {
    throw new Error("Source video is missing.");
  }
  const selectedDimensions = requestedDimensions(dimensions);
  const position = store.findNodePosition(sourceId, 300, 292);
  const nodeId = store.addNode(CANVAS_NODE_TYPES.videoBreakdown, position, {
    sourceNodeId: sourceId,
    ...(selectedDimensions.length > 0 ? { dimensions: selectedDimensions } : {}),
  }, { avoidOverlap: true });
  store.addEdge(sourceId, nodeId);
  return nodeId;
}

export function startVideoBreakdown(
  nodeId: string,
  options: { projectId: string; dimensions?: unknown; translate: Translate },
) {
  const location = readUrl();
  const state = useCanvasStore.getState();
  const node = state.nodes.find((candidate) => candidate.id === nodeId);
  if (!node || !isVideoBreakdownNode(node)) throw new Error("Breakdown node is missing.");
  if (node.data.isBreakingDown) throw new Error(options.translate("videoBreakdown.running"));
  const upstream = videoBreakdownSource(upstreamNodesInEdgeOrder(state.nodes, state.edges, nodeId));
  const videoUrl = upstream?.data.videoUrl ?? node.data.sourceVideoUrl;
  if (!videoUrl) throw new Error(options.translate("videoBreakdown.emptyHint"));
  const selected = requestedDimensions(options.dimensions ?? node.data.dimensions);
  const dimensions = selected.length > 0 ? selected : [...VIDEO_BREAKDOWN_DIMENSIONS];
  state.updateNodeData(nodeId, {
    dimensions,
    isBreakingDown: true,
    breakdownStartedAt: Date.now(),
    breakdownError: null,
  });

  const canWriteResult = () => {
    const current = readUrl();
    return current.project === location.project && current.canvas === location.canvas
      && useCanvasStore.getState().nodes.some((candidate) => candidate.id === nodeId);
  };
  const submission = submitFreezoneVideoBreakdown(options.projectId, { videoUrl, dimensions });
  const completion = submission.then(async (ref) => {
    const response = ref?.task_key
      ? (await awaitTaskCompletion(ref.task_key, options.projectId, { taskType: ref.task_type })).result
      : ref;
    if (!canWriteResult()) return null;
    const outcome = landVideoBreakdownResult({
      nodeId,
      result: (response ?? {}) as unknown as FreezoneVideoBreakdownResult,
      labels: {
        storyboardFallbackLabel: (index) => options.translate("videoBreakdown.groups.storyboard", {
          index: String(index).padStart(2, "0"),
        }),
        motionFallbackLabel: options.translate("videoBreakdown.groups.motion"),
        musicFallbackLabel: options.translate("videoBreakdown.groups.music"),
      },
    });
    const error = outcome === "empty" ? options.translate("videoBreakdown.emptyResult") : null;
    useCanvasStore.getState().updateNodeData(nodeId, { isBreakingDown: false, breakdownError: error });
    return error;
  }).catch((error: unknown) => {
    if (!canWriteResult()) return null;
    const message = error instanceof Error ? error.message : String(error);
    useCanvasStore.getState().updateNodeData(nodeId, { isBreakingDown: false, breakdownError: message });
    return options.translate("videoBreakdown.failed");
  });
  return { submission, completion };
}
