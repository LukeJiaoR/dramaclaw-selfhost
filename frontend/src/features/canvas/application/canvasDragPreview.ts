// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { NodeChange, useStoreApi } from '@xyflow/react';
import type { CanvasNode } from '../domain/canvasNodes';

type FlowStore = Pick<ReturnType<typeof useStoreApi>, 'getState' | 'setState' | 'subscribe'>;
type FlowState = ReturnType<FlowStore['getState']>;
type Position = CanvasNode['position'];
type NodeOffset = Position & { id: string };
type PositionChange = Extract<NodeChange<CanvasNode>, { type: 'position' }>;
type PreviewMove = PositionChange & { position: Position; dragging: true };

export const CANVAS_DEFAULT_EDGE_TYPE = 'disconnectableEdge';

function isPreviewMove(change: NodeChange<CanvasNode>): change is PreviewMove {
  return change.type === 'position' && change.dragging === true && change.position !== undefined;
}

function canPreview(state: FlowState, changes: readonly PreviewMove[]): boolean {
  // React Flow applies extent/origin constraints when it adopts controlled
  // nodes. Leave bounded or expanding groups on that path.
  if (state.nodeExtent.some(([x, y]) => Number.isFinite(x) || Number.isFinite(y))) return false;
  const { nodeLookup, parentLookup } = state;
  const isUnbounded = (id: string): boolean => {
    const node = nodeLookup.get(id);
    if (!node || node.extent || node.expandParent) return false;
    for (const childId of parentLookup.get(id)?.keys() ?? []) {
      if (!isUnbounded(childId)) return false;
    }
    return true;
  };
  // Moving a member also controls when its group fits itself around it.
  return changes.every(({ id }) => !nodeLookup.get(id)?.parentId && isUnbounded(id));
}

function localNode(state: FlowState, { id, position }: PreviewMove) {
  const node = state.nodeLookup.get(id);
  if (!node || node.selected || node.parentId || state.parentLookup.has(id) || state.connection.inProgress) return null;

  // Local previews leave React Flow's culling geometry unchanged. Both the
  // starting box and the preview must be on screen so its edges stay mounted.
  const { x, y } = node.internals.positionAbsolute;
  const [tx, ty, zoom] = state.transform;
  const { width = node.width ?? 0, height = node.height ?? 0 } = node.measured;
  const fits = (left: number, top: number) =>
    left * zoom + tx > 0 && top * zoom + ty > 0 &&
    (left + width) * zoom + tx < state.width &&
    (top + height) * zoom + ty < state.height;
  return width > 0 && height > 0 && fits(x, y) &&
    fits(x + position.x - node.position.x, y + position.y - node.position.y) ? node : null;
}

function hasOnlyLocalEdges(state: FlowState, id: string): boolean {
  return !state.edges.some((edge) =>
    (edge.source === id || edge.target === id) &&
    (edge.selected || (edge.type && edge.type !== CANVAS_DEFAULT_EDGE_TYPE)),
  );
}

/**
 * D3/React Flow still owns input, snapping to the drag grid, and auto-pan.
 * We draw its drag coordinates without replacing the controlled graph. A
 * plain node uses a local CSS translation and only notifies its edge ends.
 * For other eligible moves we publish through React Flow's render lookup so
 * toolbars, groups, the minimap and viewport culling see the moving geometry.
 */
export function createCanvasDragPreview(flow: FlowStore) {
  const touched = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  let latest: readonly PreviewMove[] | null = null;
  let frame: number | null = null;
  let local: {
    id: string;
    element: HTMLElement;
    transform: FlowState['transform'];
    edges: FlowState['edges'];
    offset?: NodeOffset;
  } | null = null;

  function subscribeToNode(id: string, notify: () => void) {
    let callbacks = listeners.get(id);
    if (!callbacks) listeners.set(id, callbacks = new Set());
    callbacks.add(notify);
    return () => {
      callbacks.delete(notify);
      if (callbacks.size === 0) listeners.delete(id);
    };
  }

  const getOffset = (id: string) => local?.id === id ? local.offset : undefined;

  function clearLocal() {
    if (!local) return;
    const { id, element } = local;
    local = null;
    element.style.removeProperty('translate');
    delete element.dataset.canvasDragPreview;
    listeners.get(id)?.forEach((notify) => notify());
  }

  function drawLookup(state: FlowState, moves: readonly PreviewMove[]) {
    const { nodeLookup, parentLookup } = state;
    let changed = false;

    function translate(id: string, dx: number, dy: number, position?: Position): void {
      const node = nodeLookup.get(id);
      if (!node || (dx === 0 && dy === 0 && (!position || node.dragging))) return;
      const { x, y } = node.internals.positionAbsolute;
      const next = {
        ...node,
        ...(position ? { position, dragging: true } : {}),
        internals: { ...node.internals, positionAbsolute: { x: x + dx, y: y + dy } },
      };
      // Wrappers compare identity, so don't mutate the old internal node.
      nodeLookup.set(id, next);
      if (node.parentId) parentLookup.get(node.parentId)?.set(id, next);
      touched.add(id);
      changed = true;
      if (dx !== 0 || dy !== 0) {
        for (const childId of parentLookup.get(id)?.keys() ?? []) translate(childId, dx, dy);
      }
    }

    for (const { id, position } of moves) {
      const node = nodeLookup.get(id);
      if (node) translate(id, position.x - node.position.x, position.y - node.position.y, position);
    }
    if (changed) flow.setState({});
  }

  function draw() {
    if (!latest) return;
    const state = flow.getState();
    if (local) {
      const change = latest[0];
      const node = localNode(state, change);
      if (node && local.element.isConnected && local.transform === state.transform && local.edges === state.edges) {
        const x = change.position.x - node.position.x;
        const y = change.position.y - node.position.y;
        if (x !== local.offset?.x || y !== local.offset?.y) {
          local.offset = { id: change.id, x, y };
          local.element.style.translate = `${x}px ${y}px`;
          listeners.get(change.id)?.forEach((notify) => notify());
        }
        return;
      }
      clearLocal();
    }
    drawLookup(state, latest);
  }

  function move(changes: readonly NodeChange<CanvasNode>[], allowLocal: boolean): boolean {
    if (changes.length === 0 || !changes.every(isPreviewMove)) return false;
    const state = flow.getState();
    if (!canPreview(state, changes)) return false;

    if (!latest && allowLocal && changes.length === 1 && localNode(state, changes[0]) &&
        hasOnlyLocalEdges(state, changes[0].id) && globalThis.CSS?.supports('translate', '0px 0px')) {
      const { id } = changes[0];
      const element = state.domNode?.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${CSS.escape(id)}"]`,
      );
      if (element && !element.style.translate) {
        element.dataset.canvasDragPreview = '';
        local = { id, element, transform: state.transform, edges: state.edges };
      }
    } else if (local && (!allowLocal || changes.length !== 1 || local.id !== changes[0].id)) {
      clearLocal();
    }

    latest = changes;
    frame ??= requestAnimationFrame(() => {
      frame = null;
      draw();
    });
    return true;
  }

  function clear() {
    latest = null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    clearLocal();
  }

  function commit() {
    clear();
    touched.clear();
  }

  function cancel() {
    clear();
    if (touched.size > 0) {
      const { nodes, setNodes } = flow.getState();
      // Re-adopt the controlled positions for the few entries we changed.
      const restored = nodes.map((node) => touched.has(node.id) ? { ...node } : node);
      touched.clear();
      setNodes(restored);
    }
  }

  function connect() {
    return flow.subscribe((state, prev) => {
      if (!latest || (state.nodes === prev.nodes && state.edges === prev.edges && state.transform === prev.transform)) return;
      if (!canPreview(state, latest)) {
        cancel();
        return;
      }
      // Reapply after an independent update re-adopts nodes. A camera move
      // hands the local preview to the lookup before culling can lose it.
      draw();
    });
  }

  return { move, commit, cancel, connect, hasPending: () => latest !== null, subscribeToNode, getOffset };
}

export const CanvasDragPreviewContext = createContext<ReturnType<typeof createCanvasDragPreview> | null>(null);

const noop = () => {};
export function useCanvasEdgeDragOffset(source: string, target: string): NodeOffset | undefined {
  const preview = useContext(CanvasDragPreviewContext);
  const subscribe = useCallback((notify: () => void) => {
    if (!preview) return noop;
    const unsubscribeSource = preview.subscribeToNode(source, notify);
    if (source === target) return unsubscribeSource;
    const unsubscribeTarget = preview.subscribeToNode(target, notify);
    return () => {
      unsubscribeSource();
      unsubscribeTarget();
    };
  }, [source, target, preview]);
  const snapshot = useCallback(() => preview?.getOffset(source) ?? preview?.getOffset(target), [source, target, preview]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
