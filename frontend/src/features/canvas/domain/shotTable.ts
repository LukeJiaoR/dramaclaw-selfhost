// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasNodeData } from "./canvasNodes";

const SCRIPT_FIELDS = [
  "duration", "visual_description", "character_1", "character_description_1",
  "character_2", "character_description_2", "shot", "character_action", "emotion",
  "scene_tags", "lighting_mood", "sound", "dialogue", "shot_prompt", "video_motion_prompt",
];
const VIDEO_STORY_FIELDS = [
  "startTime", "endTime", "duration", "visualDescription", "narrative",
  "shotSize", "cameraAngle", "cameraMovement", "focalAndDof", "lighting",
  "backgroundMusic", "voiceAndSfx", "imagePrompt", "videoMotionPrompt",
];

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function nodeShotTable(node: CanvasNode) {
  if (node.type === CANVAS_NODE_TYPES.script) {
    const script = record(node.data.scriptResult);
    if (script && Array.isArray(script.rows) && script.rows.length > 0) {
      return { script, rows: script.rows as unknown[], shotNumber: "shot_no", fields: SCRIPT_FIELDS,
        running: node.data.isGenerating === true };
    }
  }
  if (node.type === CANVAS_NODE_TYPES.videoStory && Array.isArray(node.data.rows) && node.data.rows.length > 0) {
    return { rows: node.data.rows as unknown[], shotNumber: "shotNumber", fields: VIDEO_STORY_FIELDS,
      running: node.data.isAnalyzing === true };
  }
  return undefined;
}

export function nodeShotTableText(node: CanvasNode): string | null {
  const table = nodeShotTable(node);
  if (!table) return null;
  const fields = [table.shotNumber, ...table.fields];
  return table.rows.map((row, index) => {
    const shot = record(row);
    return JSON.stringify({
      row: index + 1,
      ...Object.fromEntries(fields.flatMap((field) => {
        const value = shot?.[field];
        return typeof value === "string" || typeof value === "number" ? [[field, value]] : [];
      })),
    });
  }).join("\n");
}

/** Plan the whole edit before writing so a rejected row leaves the table intact. */
export function applyShotEdits(node: CanvasNode, edit: unknown): Partial<CanvasNodeData> {
  const table = nodeShotTable(node);
  if (!table || table.running) throw new Error("The node has no completed shot table to edit.");
  const changes = record(edit)?.rows;
  if (!Array.isArray(changes) || changes.length === 0) throw new Error("shotEdits.rows is required.");
  const rows = [...table.rows];
  for (const change of changes) {
    const entry = record(change);
    const row = entry?.row;
    if (typeof row !== "number" || !Number.isInteger(row) || row < 1 || row > rows.length) {
      throw new Error(`shotEdits row must be in 1–${rows.length}.`);
    }
    const data = record(entry?.data);
    if (!data || Object.keys(data).length === 0) throw new Error(`shotEdits row ${row} needs data.`);
    for (const [field, value] of Object.entries(data)) {
      if (!table.fields.includes(field) || !(typeof value === "string" || typeof value === "number")) {
        throw new Error(`shotEdits row ${row} has an invalid value or field: ${field}.`);
      }
    }
    rows[row - 1] = { ...record(rows[row - 1]), ...data };
  }
  return table.script ? { scriptResult: { ...table.script, rows } } : { rows } as Partial<CanvasNodeData>;
}
