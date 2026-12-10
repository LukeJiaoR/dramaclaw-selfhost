// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab

type IdentifiedNode = { id: string };
type DirectedEdge = { target: string };

const nodeLookupCache = new WeakMap<readonly IdentifiedNode[], ReadonlyMap<string, IdentifiedNode>>();
const incomingEdgeCache = new WeakMap<readonly DirectedEdge[], ReadonlyMap<string, readonly DirectedEdge[]>>();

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
    for (const edge of edges) {
      const incoming = index.get(edge.target);
      if (incoming) incoming.push(edge);
      else index.set(edge.target, [edge]);
    }
    incomingEdgeCache.set(edges, index);
    lookup = index;
  }
  return (lookup.get(targetId) ?? []) as readonly T[];
}
