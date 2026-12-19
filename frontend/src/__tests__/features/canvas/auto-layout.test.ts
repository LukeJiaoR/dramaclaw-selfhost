// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { describe, expect, it } from 'vitest';

import { computeAutoLayout, layoutGraph } from '@/features/canvas/application/autoLayout';
import { canvasNodeRect, layoutCanvasNodes, validLayoutRequest } from '@/features/canvas/application/canvasLayout';
import { selectionCamera } from '@/features/canvas/core/selection';
import {
  CANVAS_NODE_TYPES,
  type CanvasEdge,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';

const NODE_W = 320;
const NODE_H = 200;

function node(id: string, x: number, y: number): CanvasNode {
  return {
    id,
    type: 'image_gen',
    position: { x, y },
    data: {},
    measured: { width: NODE_W, height: NODE_H },
  } as unknown as CanvasNode;
}

function edge(source: string, target: string): CanvasEdge {
  return { id: `${source}->${target}`, source, target } as CanvasEdge;
}

function centerY(pos: { x: number; y: number }): number {
  return pos.y + NODE_H / 2;
}

function expectDisjoint(nodes: CanvasNode[]) {
  const boxes = nodes.map(canvasNodeRect);
  const hasOverlap = boxes.some((a, i) => boxes.slice(i + 1).some((b) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y,
  ));
  expect(hasOverlap).toBe(false);
}

describe('computeAutoLayout', () => {
  it('lays a linear chain out left-to-right following edge direction', () => {
    const nodes = [node('a', 0, 0), node('b', 0, 500), node('c', 0, 50), node('d', 0, 900)];
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'd')];

    const { positions } = computeAutoLayout(nodes, edges);

    // Columns advance with the edge order regardless of messy initial Y.
    expect(positions.a.x).toBeLessThan(positions.b.x);
    expect(positions.b.x).toBeLessThan(positions.c.x);
    expect(positions.c.x).toBeLessThan(positions.d.x);

    // A pure chain should align vertically (barycenter pulls every node to one row).
    const ys = [positions.a, positions.b, positions.c, positions.d].map(centerY);
    for (const y of ys) {
      expect(Math.abs(y - ys[0])).toBeLessThan(1);
    }
  });

  it('orders a layer to match parent order, avoiding crossed edges', () => {
    // Parents p1 (top) / p2 (bottom). Children seeded in the *crossed* order
    // (c1 below, c2 above) but edges are p1->c1, p2->c2.
    const nodes = [
      node('p1', 0, 0),
      node('p2', 0, 600),
      node('c1', 600, 600),
      node('c2', 600, 0),
    ];
    const edges = [edge('p1', 'c1'), edge('p2', 'c2')];

    const { positions } = computeAutoLayout(nodes, edges);

    // Child of the upper parent ends up above the child of the lower parent.
    expect(centerY(positions.c1)).toBeLessThan(centerY(positions.c2));
    // And each child sits roughly level with its own parent (aligned, not stacked from top).
    expect(Math.abs(centerY(positions.c1) - centerY(positions.p1))).toBeLessThan(NODE_H);
    expect(Math.abs(centerY(positions.c2) - centerY(positions.p2))).toBeLessThan(NODE_H);
  });

  it('uses long edges when ordering a deeper layer', () => {
    // c1/c2 are two levels below a shared upstream node. The direct a/b edges
    // span the intermediate layer, so they must participate in ordering even
    // though there is no real node at their midpoint.
    const nodes = [
      node('a', 0, 0),
      node('b', 0, 600),
      node('q', 0, 1200),
      node('r', 600, 600),
      node('c1', 1200, 600),
      node('c2', 1200, 0),
    ];
    const edges = [
      edge('q', 'r'),
      edge('r', 'c1'),
      edge('r', 'c2'),
      edge('a', 'c1'),
      edge('b', 'c2'),
    ];

    const { positions } = layoutGraph(
      nodes,
      edges.map(({ source, target }) => [source, target] as [string, string]),
    );

    expect(positions.get('c1')!.y).toBeLessThan(positions.get('c2')!.y);
  });

  it('returns no positions when there are no top-level nodes', () => {
    expect(computeAutoLayout([], []).positions).toEqual({});
  });

  it('uses media-card design sizes before React Flow measures new nodes', () => {
    const nodes = [
      {
        id: 'video-a',
        type: CANVAS_NODE_TYPES.video,
        position: { x: 0, y: 0 },
        data: {},
      },
      {
        id: 'video-b',
        type: CANVAS_NODE_TYPES.video,
        position: { x: 0, y: 100 },
        data: {},
      },
    ] as unknown as CanvasNode[];

    const { positions } = computeAutoLayout(nodes, []);
    const firstBottom = positions['video-a'].y + 380;
    const secondTop = positions['video-b'].y;

    expect(secondTop - firstBottom).toBeGreaterThanOrEqual(96);
  });

  it('terminates on a cyclic graph reachable from a root (no infinite loop)', () => {
    // R -> A -> B -> A : the longest-path leveling must not loop forever.
    const nodes = [node('R', 0, 0), node('A', 0, 100), node('B', 0, 200)];
    const edges = [edge('R', 'A'), edge('A', 'B'), edge('B', 'A')];

    const { positions } = computeAutoLayout(nodes, edges);

    // Every node still gets a finite position.
    for (const id of ['R', 'A', 'B']) {
      expect(Number.isFinite(positions[id].x)).toBe(true);
      expect(Number.isFinite(positions[id].y)).toBe(true);
    }
  });
});

describe('canvas command layout', () => {
  it('chooses flow order for dependencies and aligned columns for independent cards', () => {
    const cards = [node('output', 0, 0), node('source', 0, 30), node('next', 0, 80), node('last', 0, 120)];
    cards[2].measured = { width: 660, height: 160 };
    const grid = layoutCanvasNodes(cards, [], undefined, 'auto');
    expect(grid[1].position.x).toBe(660 + 64);
    expect(grid[3].position.x).toBe(grid[1].position.x);
    expect(grid[0].position.y).toBe(grid[1].position.y);
    expect(grid[2].position.y).toBe(grid[3].position.y);
    expectDisjoint(grid);
    expect(layoutCanvasNodes(grid, [], undefined, 'auto')).toBe(grid);
    const flow = layoutCanvasNodes(cards, [edge('source', 'output')], undefined, 'auto');
    expect(flow[1].position.x + NODE_W).toBeLessThan(flow[0].position.x);
    expectDisjoint(flow);
  });

  it('uses equal gaps on the main axis and aligns unequal cards on the cross axis', () => {
    const cards = [node('a', 0, 0), { ...node('b', 0, 20), measured: { width: 160, height: 100 } }, node('c', 0, 30)];
    const row = layoutCanvasNodes(cards, [], undefined, 'horizontal', { align: 'center' });
    expect(row[1].position).toEqual({ x: 384, y: 50 });
    expect(row[2].position).toEqual({ x: 608, y: 0 });
    expect(layoutCanvasNodes(row, [], undefined, 'horizontal', { align: 'center' })).toBe(row);
    const column = layoutCanvasNodes(cards, [], undefined, 'vertical', { align: 'end' });
    expect(column[1].position).toEqual({ x: 160, y: 248 });
    expect(column[2].position).toEqual({ x: 0, y: 396 });
    expect(layoutCanvasNodes(cards, [], [], 'grid')).toBe(cards);
    expect(validLayoutRequest({ mode: 'grid', node_ids: [] })).toBe(false);
    expect(validLayoutRequest({ mode: 'grid', columns: 1.5 })).toBe(false);
    expect(validLayoutRequest({ mode: 'auto', columns: 2 })).toBe(false);
    expect(validLayoutRequest({ mode: 'grid', align: 'center' })).toBe(false);
  });

  it('frames multiple nodes in absolute coordinates without including unrelated nodes', () => {
    const cards = [
      node('unrelated', -9000, 100), node('group', 100, 400),
      { ...node('child', 30, 50), parentId: 'group' }, node('end', 1410, 550),
    ];
    const size = { width: 800, height: 600 };
    const camera = selectionCamera(cards, ['child', 'end'], size)!;
    expect(camera.x).toBe(930);
    expect(camera.y).toBe(600);
    expect(1600 * camera.zoom).toBeLessThan(size.width);
    expect(selectionCamera(cards, ['child'], size)).toEqual({ x: 290, y: 550, zoom: 1 });
    expect(selectionCamera(cards, ['removed'], size)).toBeNull();
  });

  it('reserves the rendered width of unmeasured panorama cards', () => {
    const cards: CanvasNode[] = ['pano-a', 'pano-b'].map((id) => ({
      id, type: CANVAS_NODE_TYPES.pano360Viewer, position: { x: 0, y: 0 }, data: {},
    }));
    const [left, right] = layoutCanvasNodes(cards, [], undefined, 'horizontal');
    expect(right.position.x - left.position.x).toBeGreaterThan(900);
  });

  it('packs a 110-card workflow inside a tight group frame', () => {
    const group: CanvasNode = {
      id: 'workflow', type: CANVAS_NODE_TYPES.group, data: { label: 'Workflow' },
      position: { x: 100, y: 100 }, width: 24000, height: 19000,
      measured: { width: 24000, height: 19000 },
    };
    const cards: CanvasNode[] = Array.from({ length: 110 }, (_, index) => ({
      id: `card-${index}`, type: index % 2 ? CANVAS_NODE_TYPES.video : CANVAS_NODE_TYPES.textAnnotation,
      parentId: group.id, position: { x: index * 23, y: index * 13 }, data: {},
      measured: { width: 420 + (index % 4) * 100, height: 220 + (index % 6) * 60 },
    }));
    const [frame, ...members] = layoutCanvasNodes([group, ...cards], [], [group.id], 'grid');

    expectDisjoint(members);
    expect(frame.width).toBeLessThan(8000);
    expect(frame.height).toBeLessThan(6500);
    expect(frame.width).toBe(Math.max(...members.map(canvasNodeRect).map((box) => box.x + box.width)) + 20);
    expect(frame.height).toBe(Math.max(...members.map(canvasNodeRect).map((box) => box.y + box.height)) + 20);
    const result = [frame, ...members];
    expect(layoutCanvasNodes(result, [], [group.id], 'grid')).toBe(result);
  });

  it('arranges a subset in parent coordinates and avoids fixed cards at both levels', () => {
    const group: CanvasNode = {
      id: 'group', type: CANVAS_NODE_TYPES.group, data: { label: 'Group' },
      position: { x: 100, y: 100 }, width: 410, height: 280,
    };
    const fixed = node('inside', 20, 34);
    const children = [fixed, node('a', 20, 34), node('b', 24, 40)].map((card) => ({ ...card, parentId: group.id }));
    const outside = node('outside', 530, 100);
    const [frame, obstacle, ...laidOut] = layoutCanvasNodes([group, outside, ...children], [], ['a', 'b'], 'horizontal');

    expect(obstacle).toBe(outside);
    expect(laidOut[0]).toBe(children[0]);
    expect(laidOut[1].parentId).toBe(group.id);
    expectDisjoint([frame, outside]);
    expectDisjoint(laidOut);
    expect(laidOut[2].position.x - laidOut[1].position.x).toBeGreaterThan(NODE_W);
  });
});
