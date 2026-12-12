// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import {
  isGroupNode, isProtectedProjectionGroupNode, isStoryboardGroupNode, isStoryGroupNode,
  type CanvasEdge, type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';
import { isPresetManagedNode } from '@/features/canvas/domain/mainlineNodeFlags';
import { getNodeSize, layoutGraph } from './autoLayout';

export type CanvasLayoutMode = 'auto' | 'horizontal' | 'vertical' | 'grid' | 'graph';
export type CanvasLayoutOptions = { columns?: number; align?: 'start' | 'center' | 'end' };

export function validLayoutRequest(value: {
  mode?: unknown; columns?: unknown; align?: unknown; focus?: unknown; node_ids?: unknown;
}): value is CanvasLayoutOptions & { mode: CanvasLayoutMode; focus?: boolean; node_ids?: string[] } {
  const { mode, columns, align, focus, node_ids: ids } = value;
  if (mode !== 'auto' && mode !== 'horizontal' && mode !== 'vertical' && mode !== 'grid' && mode !== 'graph') return false;
  if (columns !== undefined && (mode !== 'grid' || typeof columns !== 'number' || !Number.isSafeInteger(columns) || columns < 1)) return false;
  if (align !== undefined && ((mode !== 'horizontal' && mode !== 'vertical')
    || (align !== 'start' && align !== 'center' && align !== 'end'))) return false;
  if (focus !== undefined && typeof focus !== 'boolean') return false;
  // Only omission targets the entire canvas. Never widen a malformed selection.
  return ids === undefined || (Array.isArray(ids) && ids.length > 0
    && ids.every((id) => typeof id === 'string' && id.trim().length > 0));
}

type Position = CanvasNode['position'];
type Rect = Position & ReturnType<typeof getNodeSize>;

const COLUMN_GAP = 64;
const ROW_GAP = 48;
const GROUP_SIDE = 20;
const GROUP_TOP = 34;

export function canvasNodeRect(node: CanvasNode): Rect {
  const { width, height } = getNodeSize(node);
  return { ...node.position, width: Math.ceil(width), height: Math.ceil(height) };
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x
    && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
}

/** Keep the preferred position when it fits, otherwise use the nearest clear side. */
export function findCanvasSpace(box: Rect, obstacles: readonly Rect[], minimum?: Position): Position {
  const gap = ROW_GAP;
  const x = Math.max(minimum?.x ?? -Infinity, Math.round(box.x));
  const y = Math.max(minimum?.y ?? -Infinity, Math.round(box.y));
  const anchored = { ...box, x, y };
  if (!obstacles.some((other) => overlaps(anchored, other, gap))) return { x, y };

  // Each obstacle creates a forbidden interval along an axis. Jump across the
  // intervals in order, so several touching obstacles cost only one sweep.
  const findOnAxis = (axis: 'x' | 'y', reverse: boolean): number => {
    const cross = axis === 'x' ? 'y' : 'x';
    const size = axis === 'x' ? 'width' : 'height';
    const crossSize = axis === 'x' ? 'height' : 'width';
    const lower = (other: Rect) => other[axis] - box[size] - gap;
    const upper = (other: Rect) => other[axis] + other[size] + gap;
    const blocking = obstacles.filter((other) => anchored[cross] < other[cross] + other[crossSize] + gap
      && anchored[cross] + box[crossSize] + gap > other[cross]);
    blocking.sort((a, b) => reverse ? upper(b) - upper(a) : lower(a) - lower(b));
    let cursor = anchored[axis];
    for (const other of blocking) {
      if (cursor > lower(other) && cursor < upper(other)) {
        cursor = reverse ? Math.floor(lower(other)) : Math.ceil(upper(other));
      }
    }
    return cursor;
  };

  const positions = [
    { x: findOnAxis('x', false), y }, { x, y: findOnAxis('y', false) },
    { x: findOnAxis('x', true), y }, { x, y: findOnAxis('y', true) },
  ].filter((pos) => !minimum || (pos.x >= minimum.x && pos.y >= minimum.y));
  const distance = (pos: Position) => Math.abs(pos.x - x) + Math.abs(pos.y - y);
  return positions.reduce((best, pos) => distance(pos) < distance(best) ? pos : best);
}

function canArrangeChildren(node: CanvasNode): boolean {
  return isGroupNode(node) && !isStoryboardGroupNode(node)
    && !isStoryGroupNode(node) && !isProtectedProjectionGroupNode(node);
}

function layoutRows(nodes: CanvasNode[], mode: CanvasLayoutMode, options: CanvasLayoutOptions) {
  const columns = mode === 'horizontal' ? nodes.length : mode === 'vertical' ? 1
    : Math.min(nodes.length, options.columns ?? Math.max(2, Math.round(Math.sqrt(nodes.length))));
  const sizes = nodes.map(canvasNodeRect);
  const widths = Array<number>(columns).fill(0);
  const heights = Array<number>(Math.ceil(nodes.length / columns)).fill(0);
  // Shared tracks keep every column aligned even when card sizes differ by row.
  sizes.forEach(({ width, height }, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    widths[col] = Math.max(widths[col], width);
    heights[row] = Math.max(heights[row], height);
  });
  const alignment = options.align === 'center' ? 0.5 : options.align === 'end' ? 1 : 0;
  let x = 0;
  let y = 0;
  const positions = new Map<string, Position>();
  nodes.forEach((node, index) => {
    const { width, height } = sizes[index];
    const col = index % columns;
    const row = Math.floor(index / columns);
    if (index > 0 && col === 0) {
      x = 0;
      y += heights[row - 1] + ROW_GAP;
    }
    positions.set(node.id, {
      x: x + (widths[col] - width) * alignment,
      y: y + (heights[row] - height) * alignment,
    });
    x += widths[col] + COLUMN_GAP;
  });
  return positions;
}

/** Arrange each set of siblings in its own coordinate space, leaving unrelated nodes as obstacles. */
export function layoutCanvasNodes(
  nodes: CanvasNode[], edges: CanvasEdge[], nodeIds: readonly string[] | undefined,
  mode: CanvasLayoutMode | 'preserve', options: CanvasLayoutOptions = {},
): CanvasNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const order = new Map(nodeIds?.map((id, index) => [id, index]));
  const children = new Map<string | undefined, CanvasNode[]>();
  for (const node of nodes) {
    const parentId = node.parentId && byId.has(node.parentId) ? node.parentId : undefined;
    const siblings = children.get(parentId) ?? [];
    siblings.push(node);
    children.set(parentId, siblings);
  }
  const changed = new Map<string, CanvasNode>();
  const get = (node: CanvasNode) => changed.get(node.id) ?? node;

  const position = (node: CanvasNode, pos: Position) => {
    if (node.position.x !== pos.x || node.position.y !== pos.y) {
      changed.set(node.id, { ...node, position: pos });
    }
  };

  function arrangeSiblings(parent: CanvasNode | undefined, arrangeAll: boolean) {
    const siblings = (children.get(parent?.id) ?? []).filter((node) => !node.hidden);
    const eligible = (node: CanvasNode) => mode === 'preserve' || (
      !isPresetManagedNode(node) && !isProtectedProjectionGroupNode(node) && !isStoryGroupNode(node)
    );
    const targets = siblings.filter((node) => eligible(node) && (arrangeAll || order.has(node.id)));
    const targetIds = new Set(targets.map((node) => node.id));
    for (const node of siblings) {
      if (canArrangeChildren(node)) {
        arrangeSiblings(node, mode !== 'preserve' && targetIds.has(node.id));
      }
    }
    const grown = siblings.filter((node) => !targetIds.has(node.id) && changed.has(node.id));
    const grownIds = new Set(grown.map((node) => node.id));
    const occupied = siblings.filter((node) => !targetIds.has(node.id) && !grownIds.has(node.id)).map(canvasNodeRect);
    const minimum = parent ? { x: GROUP_SIDE, y: GROUP_TOP } : undefined;
    const compact = mode !== 'preserve' && targets.length === siblings.length;

    if (mode === 'preserve') {
      for (const node of targets.map(get)) {
        const pos = findCanvasSpace(canvasNodeRect(node), occupied, minimum);
        position(node, pos);
        occupied.push(canvasNodeRect(get(node)));
      }
    } else if (targets.length > 0) {
      const selected = targets.map(get).sort((a, b) => {
        if (!arrangeAll) return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
        if (mode === 'horizontal') return a.position.x - b.position.x || a.position.y - b.position.y;
        return a.position.y - b.position.y || a.position.x - b.position.x;
      });
      const edgePairs: Array<[string, string]> = [];
      if (mode === 'graph' || mode === 'auto') {
        // For a root group, its members' connections describe the dependencies
        // of the whole group. Project them onto siblings for this layout pass.
        const representative = new Map<string, string>();
        for (const node of selected) {
          const pending = [node];
          for (const member of pending) {
            if (representative.has(member.id)) continue;
            representative.set(member.id, node.id);
            pending.push(...(children.get(member.id) ?? []));
          }
        }
        for (const edge of edges) {
          const source = representative.get(edge.source);
          const target = representative.get(edge.target);
          if (source && target && source !== target) edgePairs.push([source, target]);
        }
      }
      const graph = mode === 'graph' || (mode === 'auto' && edgePairs.length > 0);
      const local = graph ? layoutGraph(selected, edgePairs).positions : layoutRows(selected, mode, options);
      let width = 0;
      let height = 0;
      let x = Infinity;
      let y = Infinity;
      for (const node of selected) {
        const rect = canvasNodeRect(node);
        const pos = local.get(node.id)!;
        width = Math.max(width, Math.round(pos.x) + rect.width);
        height = Math.max(height, Math.round(pos.y) + rect.height);
        x = Math.min(x, node.position.x);
        y = Math.min(y, node.position.y);
      }
      const anchor = findCanvasSpace({
        x: parent && compact ? GROUP_SIDE : x,
        y: parent && compact ? GROUP_TOP : y,
        width, height,
      }, occupied, minimum);
      for (const node of selected) {
        const pos = local.get(node.id)!;
        position(node, { x: anchor.x + Math.round(pos.x), y: anchor.y + Math.round(pos.y) });
        occupied.push(canvasNodeRect(get(node)));
      }
    }

    for (const node of grown.map(get)) {
      const pos = findCanvasSpace(canvasNodeRect(node), occupied, minimum);
      position(node, pos);
      occupied.push(canvasNodeRect(get(node)));
    }

    if (parent && occupied.length > 0 && (targets.length > 0 || grown.length > 0)) {
      const old = canvasNodeRect(parent);
      const width = Math.max(compact ? 220 : old.width, ...occupied.map((rect) => rect.x + rect.width + GROUP_SIDE));
      const height = Math.max(compact ? 140 : old.height, ...occupied.map((rect) => rect.y + rect.height + GROUP_SIDE));
      if (width !== old.width || height !== old.height) {
        changed.set(parent.id, { ...parent, width, height, style: { ...parent.style, width, height } });
      }
    }
  }

  arrangeSiblings(undefined, nodeIds === undefined && mode !== 'preserve');
  return changed.size > 0 ? nodes.map(get) : nodes;
}
