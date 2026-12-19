// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
interface CanvasNodeFrameOptions {
  selected?: boolean;
  mainline?: boolean;
  dashed?: boolean;
}

export const CANVAS_NODE_PANEL_SURFACE_CLASS = "bg-surface-dark";
/** Border overlays media instead of shrinking its aspect-ratio content box. */
export const CANVAS_NODE_MEDIA_FRAME_CLASS = "canvas-node-media-frame";
export const CANVAS_NODE_INPUT_SURFACE_CLASS = "bg-surface-dark";
export const CANVAS_NODE_INPUT_BODY_FRAME_CLASS =
  "border-[var(--ui-border-strong)] hover:border-text-dark/25 focus-within:border-text-dark/30";
export const CANVAS_NODE_INPUT_FRAME_CLASS =
  "border-[var(--ui-border-strong)] shadow-[var(--ui-shadow-panel)]";
export const CANVAS_NODE_INPUT_BODY_SELECTED_FRAME_CLASS =
  "border-[rgb(var(--accent-rgb))] ring-1 ring-[rgb(var(--accent-rgb)/0.5)]";
export const CANVAS_NODE_OPS_PANEL_CLASS =
  `canvas-node-transient-ui border bg-[var(--ui-surface-modal)] text-text-dark ${CANVAS_NODE_INPUT_FRAME_CLASS}`;
export const CANVAS_NODE_INPUT_PLACEHOLDER_CLASS =
  "canvas-node-input-placeholder placeholder:text-[var(--canvas-node-input-placeholder)]";

// Media controls follow the card width. The prompt and reference rows determine
// height so an empty editor never covers the next row with unused space.
export const MEDIA_PANEL_WIDTH = "clamp(480px, 100%, 560px)";
export const MEDIA_INLINE_PROMPT_CLASS = "min-h-10 max-h-16 focus-within:max-h-34";
export const MEDIA_PANEL_CLASS =
  `nodrag absolute left-1/2 flex -translate-x-1/2 flex-col rounded-[var(--node-radius)] ${CANVAS_NODE_OPS_PANEL_CLASS}`;
export const MEDIA_RESOLUTION_CLASS =
  "absolute -top-7 right-1 z-20 text-xs tabular-nums text-text-dark/80 transition-opacity duration-[var(--duration-fast)] motion-reduce:transition-none";
export const MEDIA_EMPTY_ACTION_CLASS =
  "nodrag inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-text-dark/80 transition-colors hover:bg-text-dark/[0.07] hover:text-text-dark focus-visible:ring-2 focus-visible:ring-[rgb(var(--accent-rgb))]";

export const CANVAS_NODE_TOOLBAR_SURFACE_CLASS = CANVAS_NODE_OPS_PANEL_CLASS;
// 圆角 12px 而不是 rounded-full：这些工具条有 36~40px 高，全胶囊的两头圆得过分
// （用户反馈「圆角太大了」，裁剪 / 旋转 / 视频详情三处同一个观感问题）。
// 12px 落在 --radius-sm 上，读起来是「圆角矩形」而不是药丸。
export const CANVAS_NODE_TOOLBAR_PILL_CLASS =
  `rounded-[12px] ${CANVAS_NODE_TOOLBAR_SURFACE_CLASS} p-1.5`;
export const CANVAS_NODE_TOOLBAR_CARD_CLASS =
  `rounded-2xl ${CANVAS_NODE_TOOLBAR_SURFACE_CLASS}`;

export function canvasNodeFrameClass({
  selected = false,
  mainline = false,
  dashed = false,
}: CanvasNodeFrameOptions): string {
  const borderStyle = dashed ? "border-dashed" : "border-solid";
  const transition = "transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none";
  if (selected) {
    return `${borderStyle} ${transition} ${CANVAS_NODE_INPUT_BODY_SELECTED_FRAME_CLASS}`;
  }
  return mainline
    ? `${borderStyle} ${transition} border-text-dark/20 hover:border-text-dark/30`
    : `${borderStyle} ${transition} border-[var(--ui-border-strong)] hover:border-text-dark/25`;
}
