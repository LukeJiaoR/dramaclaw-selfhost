// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { getNodeSize } from '../application/autoLayout';
import type { CanvasNode } from '../domain/canvasNodes';
import { resolveAbsolutePosition, type CanvasStoreApi } from './canvasStore';

/** Use store geometry even when React Flow hasn't mounted an offscreen card yet. */
export function selectionCamera(
  nodes: readonly CanvasNode[],
  ids: readonly string[],
  viewport: { width: number; height: number },
) {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const id of ids) {
    const node = byId.get(id);
    if (!node || node.hidden) continue;
    const { x, y } = resolveAbsolutePosition(node, byId);
    const { width, height } = getNodeSize(node);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  const zoom = Math.min(1, viewport.width * 0.82 / (right - left), viewport.height * 0.8 / (bottom - top));
  return { x: (left + right) / 2, y: (top + bottom) / 2, zoom: Math.max(0.1, zoom) };
}

/**
 * Selects one node and deselects the rest. The `select` changes go through
 * `onNodesChange` as well as `setSelectedNode`, because the canvas view syncs
 * node `selected` flags back into the store and would undo a store-only write.
 */
export function selectNodeExclusively(store: CanvasStoreApi, nodeId: string): void {
  const state = store.getState();
  if (!state.nodes.some((node) => node.id === nodeId)) return;
  const changes = state.nodes
    .filter((node) => Boolean(node.selected) !== (node.id === nodeId))
    .map((node) => ({
      id: node.id,
      type: 'select' as const,
      selected: node.id === nodeId,
    }));
  if (changes.length > 0 && typeof state.onNodesChange === 'function') state.onNodesChange(changes);
  if (typeof state.setSelectedNode === 'function') state.setSelectedNode(nodeId);
}

/** Selects one node and asks the view to bring it into focus. */
export function selectAndFocusNode(store: CanvasStoreApi, nodeId: string): void {
  selectNodeExclusively(store, nodeId);
  store.getState().requestFocusNode(nodeId);
}
