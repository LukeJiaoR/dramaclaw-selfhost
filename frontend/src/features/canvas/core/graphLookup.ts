// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab

type IdentifiedNode = { id: string };
type DirectedEdge = { source: string; target: string };

const nodeLookupCache = new WeakMap<readonly IdentifiedNode[], ReadonlyMap<string, IdentifiedNode>>();
const incomingEdgeCache = new WeakMap<readonly DirectedEdge[], ReadonlyMap<string, readonly DirectedEdge[]>>();
const connectedEdgeCache = new WeakMap<readonly DirectedEdge[], ReadonlyMap<string, readonly DirectedEdge[]>>();
const EMPTY_EDGES: readonly never[] = [];

function addToEdgeIndex<T>(index: Map<string, T[]>, nodeId: string, edge: T): void {
  const bucket = index.get(nodeId);
  if (bucket) bucket.push(edge);
  else index.set(nodeId, [edge]);
}

/** Index each immutable node array once for all subscribers to the same snapshot. */
export function canvasNodesById<T extends IdentifiedNode>(nodes: readonly T[]): ReadonlyMap<string, T> {
  let lookup = nodeLookupCache.get(nodes);
  if (!lookup) {
    const index = new Map<string, T>();
    for (const node of nodes) index.set(node.id, node);
    nodeLookupCache.set(nodes, index);
    lookup = index;
  }
  return lookup as ReadonlyMap<string, T>;
}

/** Incoming edges retain the canvas connection order. */
export function canvasIncomingEdges<T extends DirectedEdge>(
  edges: readonly T[],
  targetId: string,
): readonly T[] {
  let lookup = incomingEdgeCache.get(edges);
  if (!lookup) {
    const index = new Map<string, T[]>();
    for (const edge of edges) addToEdgeIndex(index, edge.target, edge);
    incomingEdgeCache.set(edges, index);
    lookup = index;
  }
  return (lookup.get(targetId) ?? EMPTY_EDGES) as readonly T[];
}

/** Edges touching a node, in the original connection order. */
export function canvasConnectedEdges<T extends DirectedEdge>(
  edges: readonly T[],
  nodeId: string,
): readonly T[] {
  let lookup = connectedEdgeCache.get(edges);
  if (!lookup) {
    const index = new Map<string, T[]>();
    for (const edge of edges) {
      addToEdgeIndex(index, edge.target, edge);
      if (edge.source !== edge.target) addToEdgeIndex(index, edge.source, edge);
    }
    connectedEdgeCache.set(edges, index);
    lookup = index;
  }
  return (lookup.get(nodeId) ?? EMPTY_EDGES) as readonly T[];
}
