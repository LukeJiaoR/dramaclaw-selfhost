import { memo, useMemo } from "react";

import { resolveNodeSourceImageUrl } from "@/features/canvas/domain/canvasNodes";
import { canvasNodesById } from "../core/graphLookup";
import { useCanvasStore } from "@/stores/canvasStore";
import { LightEditorOverlay } from "./LightEditorOverlay";

export const LightEditorCanvasOverlay = memo(() => {
  const node = useCanvasStore((state) => {
    const id = state.activeLightEditorNodeId;
    return id ? canvasNodesById(state.nodes).get(id) ?? null : null;
  });
  const setNodeId = useCanvasStore((state) => state.setActiveLightEditorNodeId);

  const imageSource = useMemo(() => resolveNodeSourceImageUrl(node), [node]);

  if (!node || !imageSource) return null;

  return (
    <LightEditorOverlay
      node={node}
      imageSource={imageSource}
      onClose={() => setNodeId(null)}
    />
  );
});

LightEditorCanvasOverlay.displayName = "LightEditorCanvasOverlay";
