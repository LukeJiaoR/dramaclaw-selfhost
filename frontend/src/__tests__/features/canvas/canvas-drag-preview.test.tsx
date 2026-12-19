// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import { cleanup, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasDragPreview } from '@/features/canvas/application/canvasDragPreview';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';

type Flow = ReturnType<typeof useStoreApi>;

function renderFlowStore(nodes: CanvasNode[]): Flow {
  let result: Flow | undefined;
  function Capture() {
    const flow = useStoreApi();
    useLayoutEffect(() => { result = flow; }, [flow]);
    return null;
  }
  render(
    <ReactFlowProvider initialNodes={nodes} initialWidth={800} initialHeight={600}>
      <Capture />
    </ReactFlowProvider>,
  );
  return result!;
}

const node = (id: string, x: number, y: number, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  type: CANVAS_NODE_TYPES.imageGen,
  position: { x, y },
  data: {},
  measured: { width: 100, height: 80 },
  ...extra,
});

const move = (id: string, x: number, y: number) => ({
  id, type: 'position' as const, dragging: true, position: { x, y },
});

async function paint() {
  await new Promise(requestAnimationFrame);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('canvas drag position preview', () => {
  it('coalesces local input and only publishes the moved node’s edge offset', async () => {
    vi.stubGlobal('CSS', { supports: () => true, escape: (id: string) => id });
    const starting = [node('a', 80, 100), node('b', 280, 100)];
    const flow = renderFlowStore(starting);
    const host = document.createElement('div');
    host.innerHTML = '<div class="react-flow__node" data-id="a"></div>';
    document.body.append(host);
    const element = host.firstElementChild as HTMLElement;
    flow.setState({ domNode: host });
    const notify = vi.fn();
    const untouched = vi.fn();
    const observeFlow = vi.fn();
    const detachFlow = flow.subscribe(observeFlow);
    const preview = createCanvasDragPreview(flow);
    const detachA = preview.subscribeToNode('a', notify);
    const detachB = preview.subscribeToNode('b', untouched);
    try {
      expect(preview.move([move('a', 110, 130)], true)).toBe(true);
      expect(preview.move([move('a', 140, 160)], true)).toBe(true);
      await paint();
      expect(element.style.translate).toBe('60px 60px');
      expect(preview.getOffset('a')).toEqual({ id: 'a', x: 60, y: 60 });
      expect(notify).toHaveBeenCalledOnce();
      expect(untouched).not.toHaveBeenCalled();
      expect(observeFlow).not.toHaveBeenCalled();
      expect(flow.getState().nodeLookup.get('a')?.position).toEqual(starting[0].position);
      expect(flow.getState().nodes).toBe(starting);

      // A camera move must hand off the positions to React Flow before culling.
      const disconnect = preview.connect();
      flow.setState({ transform: [-30, -10, 1] });
      expect(element.style.translate).toBe('');
      expect(preview.getOffset('a')).toBeUndefined();
      expect(flow.getState().nodeLookup.get('a')?.internals.positionAbsolute).toEqual({ x: 140, y: 160 });
      preview.cancel();
      expect(flow.getState().nodeLookup.get('a')?.position).toEqual(starting[0].position);
      disconnect();
    } finally {
      preview.cancel();
      detachA();
      detachB();
      detachFlow();
      host.remove();
    }
  });

  it('reapplies group geometry after an independent controlled update and keeps the child relative', async () => {
    const starting = [node('group', 20, 30), node('child', 5, 10, { parentId: 'group' }), node('b', 520, 100)];
    const flow = renderFlowStore(starting);
    const preview = createCanvasDragPreview(flow);
    const disconnect = preview.connect();
    try {
      expect(preview.move([move('group', 95, 130), move('b', 595, 200)], true)).toBe(true);
      await paint();
      expect(flow.getState().nodes).toBe(starting);
      expect(flow.getState().nodeLookup.get('child')?.internals.positionAbsolute).toEqual({ x: 100, y: 140 });

      const next = starting.map((original) =>
        original.id === 'group' ? { ...original, data: { displayName: 'Updated' } } : original,
      );
      flow.getState().setNodes(next);
      const { nodeLookup } = flow.getState();
      expect(nodeLookup.get('group')?.data.displayName).toBe('Updated');
      expect(nodeLookup.get('group')?.position).toEqual({ x: 95, y: 130 });
      expect(nodeLookup.get('child')?.position).toEqual({ x: 5, y: 10 });
      expect(nodeLookup.get('child')?.internals.positionAbsolute).toEqual({ x: 100, y: 140 });

      preview.cancel();
      expect(nodeLookup.get('group')?.position).toEqual(starting[0].position);
      expect(nodeLookup.get('child')?.internals.positionAbsolute).toEqual({ x: 25, y: 40 });
      expect(nodeLookup.get('group')?.data.displayName).toBe('Updated');
    } finally {
      preview.cancel();
      disconnect();
    }
  });
});
