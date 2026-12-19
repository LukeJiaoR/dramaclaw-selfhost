// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import {
  CANVAS_NODE_TYPES,
  DEFAULT_NODE_WIDTH,
  EXPORT_RESULT_NODE_DEFAULT_WIDTH,
  EXPORT_RESULT_NODE_LAYOUT_HEIGHT,
  isGroupNode,
  type CanvasEdge,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';

import { BEAT_SUMMARY_SIZE, SKILL_SUMMARY_SIZE, PROMPT_SUMMARY_SIZE } from '../domain/summarySizes';
import { isSystemManagedNodeData } from '../domain/mainlineNodeFlags';

const DEFAULT_NODE_HEIGHT = 320;
const COLUMN_GAP = 80;
const ROW_GAP = 48;
// 同一行内两个连通分量之间的水平间距，比纵向间距略大以便视觉分隔。
const COMPONENT_GAP_X = 120;
// 不同行之间的纵向间距。
const COMPONENT_GAP_Y = 96;
// 重心法分配纵坐标后，允许保留的最大「全宽空白带」高度。超过它的空白带会被压缩到
// 这个值——空白带指某段 Y 区间内组件里没有任何节点覆盖，压缩纯粹是把带下方所有节点
// 统一上移，相对几何与连线走向不变，只删掉视觉上的大片空隙。
const MAX_VERTICAL_GAP = 120;
// 整理后画布的目标宽高比（屏幕通常 16:9 略宽于 1，这里取 1.6:1）。
// 用来根据总面积估算 shelf 打包的条带宽度，避免所有连通分量被堆成一条
// 几千像素长的纵向带子（旧版行为）。
const TARGET_PAGE_ASPECT = 16 / 9;

interface NodeSize {
  width: number;
  height: number;
}

export const FIXED_CANVAS_NODE_SIZES: Partial<Record<CanvasNode['type'], NodeSize>> = {
  [CANVAS_NODE_TYPES.htmlArtifact]: { width: 384, height: 226 },
  [CANVAS_NODE_TYPES.previz]: { width: 360, height: 220 },
  [CANVAS_NODE_TYPES.videoCompose]: { width: 360, height: 220 },
  [CANVAS_NODE_TYPES.videoBreakdown]: { width: 300, height: 292 },
  [CANVAS_NODE_TYPES.style]: { width: 220, height: 124 },
};

// Chat-created workflows are laid out before React Flow has measured the new
// nodes. Use the component design sizes in that first pass so large media cards
// do not overlap; a measured pass may refine these values afterward.
const FALLBACK_NODE_SIZES: Partial<Record<string, NodeSize>> = {
  [CANVAS_NODE_TYPES.video]: { width: 580, height: 380 },
  [CANVAS_NODE_TYPES.imageGen]: { width: 580, height: 360 },
  [CANVAS_NODE_TYPES.imageEdit]: { width: 640, height: 520 },
  [CANVAS_NODE_TYPES.exportImage]: {
    width: EXPORT_RESULT_NODE_DEFAULT_WIDTH,
    height: EXPORT_RESULT_NODE_LAYOUT_HEIGHT,
  },
  [CANVAS_NODE_TYPES.textAnnotation]: { width: 440, height: 320 },
  [CANVAS_NODE_TYPES.audio]: { width: 480, height: 210 },
  [CANVAS_NODE_TYPES.upload]: { width: 320, height: 350 },
  [CANVAS_NODE_TYPES.pano360Viewer]: { width: 900, height: 540 },
  [CANVAS_NODE_TYPES.threeDWorld]: { width: 340, height: 210 },
  [CANVAS_NODE_TYPES.beatContext]: BEAT_SUMMARY_SIZE,
  [CANVAS_NODE_TYPES.script]: { width: 480, height: 320 },
  [CANVAS_NODE_TYPES.skill]: SKILL_SUMMARY_SIZE,
  [CANVAS_NODE_TYPES.videoStory]: { width: 720, height: 360 },
  [CANVAS_NODE_TYPES.storyboardSplit]: { width: 440, height: 320 },
};

export function getNodeSize(node: CanvasNode): NodeSize {
  const fallback = node.type === CANVAS_NODE_TYPES.textAnnotation && isSystemManagedNodeData(node.data)
    ? PROMPT_SUMMARY_SIZE
    : node.type === CANVAS_NODE_TYPES.script && node.data.result
    ? { width: 800, height: 400 }
    : FALLBACK_NODE_SIZES[node.type];
  const positive = (size: unknown): number | undefined =>
    typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : undefined;
  const fixed = FIXED_CANVAS_NODE_SIZES[node.type];
  const explicitWidth = fixed?.width ?? positive(node.width) ?? positive(node.style?.width);
  const explicitHeight = fixed?.height ?? positive(node.height) ?? positive(node.style?.height);
  // Group frames are resized in the store before React Flow can remeasure them.
  const width = (isGroupNode(node) ? explicitWidth : undefined)
    ?? positive(node.measured?.width) ?? explicitWidth ?? fallback?.width ?? DEFAULT_NODE_WIDTH;
  const height = (isGroupNode(node) ? explicitHeight : undefined)
    ?? positive(node.measured?.height) ?? explicitHeight ?? fallback?.height ?? DEFAULT_NODE_HEIGHT;
  return { width, height };
}

function computeComponents(
  nodes: CanvasNode[],
  edgePairs: Array<[string, string]>
): CanvasNode[][] {
  const idMap = new Map(nodes.map((node) => [node.id, node] as const));
  const adjacency = new Map<string, Set<string>>();
  for (const node of nodes) {
    adjacency.set(node.id, new Set());
  }
  for (const [source, target] of edgePairs) {
    adjacency.get(source)?.add(target);
    adjacency.get(target)?.add(source);
  }

  const visited = new Set<string>();
  const components: CanvasNode[][] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) {
      continue;
    }
    const stack = [node.id];
    const component: CanvasNode[] = [];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (visited.has(id)) {
        continue;
      }
      visited.add(id);
      const current = idMap.get(id);
      if (!current) {
        continue;
      }
      component.push(current);
      const neighbors = adjacency.get(id);
      if (!neighbors) {
        continue;
      }
      for (const neighborId of neighbors) {
        if (!visited.has(neighborId)) {
          stack.push(neighborId);
        }
      }
    }
    if (component.length > 0) {
      components.push(component);
    }
  }
  return components;
}

function computeLevels(
  nodeIds: string[],
  outgoing: Map<string, string[]>,
  incoming: Map<string, string[]>
): Map<string, number> {
  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const id of nodeIds) {
    if ((incoming.get(id) ?? []).length === 0) {
      level.set(id, 0);
      queue.push(id);
    }
  }
  // 最长路径分层；用节点总数做层级上限，避免「环 + 上游入口」时 candidate 无限增长
  // 导致死循环（用户手动连线没有任何环检测，整理时会卡死整页）。简单路径层级不超过
  // N-1，所以 DAG 永远碰不到这个上限、行为不变；环里的节点则在上限处停止传播。
  const maxLevel = nodeIds.length;
  while (queue.length > 0) {
    const id = queue.shift()!;
    const currentLevel = level.get(id) ?? 0;
    for (const target of outgoing.get(id) ?? []) {
      const candidate = currentLevel + 1;
      if (candidate > maxLevel) {
        continue;
      }
      const existing = level.get(target);
      if (existing === undefined || candidate > existing) {
        level.set(target, candidate);
        queue.push(target);
      }
    }
  }
  for (const id of nodeIds) {
    if (!level.has(id)) {
      level.set(id, 0);
    }
  }
  return level;
}

interface LayoutComponentResult {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

// 排序/坐标的迭代次数：经验上 4~8 趟即可收敛，过多收益递减。
const ORDER_SWEEPS = 6;
const COORD_SWEEPS = 8;
// 中位数排序后再做少量相邻交换。交换只会影响相邻两列的局部交叉数，
// 因此在节点较多的画布上仍然是可控的，同时能处理多个边重心相等的情况。
const TRANSPOSE_SWEEPS = 8;

interface LayeredEdge {
  source: string;
  target: string;
}

function median(sortedValues: number[]): number {
  const n = sortedValues.length;
  if (n === 0) {
    return 0;
  }
  const mid = Math.floor(n / 2);
  return n % 2 === 1
    ? sortedValues[mid]
    : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

function mean(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((acc, value) => acc + value, 0) / values.length;
}

/** Count inversions between two endpoint groups in the opposite layer. */
function countOrderedPairs(
  first: string[],
  second: string[],
  oppositeIndex: Map<string, number>,
): number {
  let crossings = 0;
  for (const firstId of first) {
    const firstIndex = oppositeIndex.get(firstId);
    if (firstIndex === undefined) {
      continue;
    }
    for (const secondId of second) {
      const secondIndex = oppositeIndex.get(secondId);
      if (secondIndex !== undefined && firstIndex > secondIndex) {
        crossings += 1;
      }
    }
  }
  return crossings;
}

/**
 * 在固定的层内顺序下，把各节点中心尽量贴近 `desired`，同时保证相邻节点不重叠
 * （间距 = 两者半高之和 + ROW_GAP）。先按顺序做一次向下挤压消重叠，再整体
 * 平移使该列中心的均值对齐 desired 的均值，避免多趟迭代后整列单向漂移。
 */
function resolveColumnCenters(
  orderedIds: string[],
  desired: Map<string, number>,
  heights: Map<string, number>,
  centerY: Map<string, number>,
  rowGap: number
): void {
  const n = orderedIds.length;
  if (n === 0) {
    return;
  }
  const centers = orderedIds.map((id) => desired.get(id) ?? centerY.get(id) ?? 0);
  for (let i = 1; i < n; i += 1) {
    const prevHalf = (heights.get(orderedIds[i - 1]) ?? DEFAULT_NODE_HEIGHT) / 2;
    const currHalf = (heights.get(orderedIds[i]) ?? DEFAULT_NODE_HEIGHT) / 2;
    const minCenter = centers[i - 1] + prevHalf + rowGap + currHalf;
    if (centers[i] < minCenter) {
      centers[i] = minCenter;
    }
  }
  const desiredMean = mean(orderedIds.map((id) => desired.get(id) ?? centerY.get(id) ?? 0));
  const shift = desiredMean - mean(centers);
  for (let i = 0; i < n; i += 1) {
    centerY.set(orderedIds[i], centers[i] + shift);
  }
}

/**
 * 压缩组件内的「全宽纵向空白带」。重心法可能把稀疏区域拉得很开，导致某段 Y 区间里
 * 所有列都没有节点——一条横贯的空白带。这里按节点纵向区间的并集找出这些空白带，把
 * 超过 MAX_VERTICAL_GAP 的部分整体压掉：对空白带下方的所有节点做统一上移，因此保留了
 * 相对顺序、不产生重叠、连线走向也不变，只是删掉空隙。就地修改 centerY。
 */
function compactVerticalBands(
  ids: string[],
  heights: Map<string, number>,
  centerY: Map<string, number>
): void {
  const intervals = ids
    .map((id) => {
      const half = (heights.get(id) ?? DEFAULT_NODE_HEIGHT) / 2;
      const c = centerY.get(id) ?? 0;
      return { id, top: c - half, bottom: c + half };
    })
    .sort((a, b) => a.top - b.top);
  let maxBottom = Number.NEGATIVE_INFINITY;
  let cumulativeShift = 0;
  for (const interval of intervals) {
    if (maxBottom !== Number.NEGATIVE_INFINITY && interval.top - maxBottom > MAX_VERTICAL_GAP) {
      cumulativeShift += interval.top - maxBottom - MAX_VERTICAL_GAP;
    }
    if (cumulativeShift > 0) {
      centerY.set(interval.id, (centerY.get(interval.id) ?? 0) - cumulativeShift);
    }
    maxBottom = Math.max(maxBottom, interval.bottom);
  }
}

function layoutComponent(
  componentNodes: CanvasNode[],
  edgePairs: Array<[string, string]>,
  columnGap: number,
  rowGap: number
): LayoutComponentResult {
  const ids = componentNodes.map((node) => node.id);
  const idSet = new Set(ids);
  const nodeById = new Map(componentNodes.map((node) => [node.id, node] as const));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const id of ids) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  for (const [source, target] of edgePairs) {
    if (!idSet.has(source) || !idSet.has(target) || source === target) {
      continue;
    }
    outgoing.get(source)!.push(target);
    incoming.get(target)!.push(source);
  }

  const level = computeLevels(ids, outgoing, incoming);
  // 每层真实节点 id 列表；初始顺序按原始位置（上→下、左→右），为后续迭代提供稳定起点。
  const columns = new Map<number, string[]>();
  const initialCenterY = new Map<string, number>();
  const initialX = new Map<string, number>();
  for (const node of componentNodes) {
    const lvl = level.get(node.id) ?? 0;
    const bucket = columns.get(lvl) ?? [];
    bucket.push(node.id);
    columns.set(lvl, bucket);
    const size = getNodeSize(node);
    initialCenterY.set(node.id, node.position.y + size.height / 2);
    initialX.set(node.id, node.position.x);
  }
  const sortedLevels = [...columns.keys()].sort((a, b) => a - b);

  // 把跨越多层的边拆成虚拟分段节点。只参与排序，不参与最终尺寸和坐标输出。
  // 这样长边也会进入每一层的中位数与交叉计数，避免只看相邻真实节点造成的错排。
  const orderedColumns = new Map<number, string[]>();
  const layerInitialCenterY = new Map<string, number>();
  const layerInitialX = new Map<string, number>();
  const virtualIds = new Set<string>();
  const layeredIncoming = new Map<string, string[]>();
  const layeredOutgoing = new Map<string, string[]>();
  const layeredEdges: LayeredEdge[] = [];

  const addLayerVertex = (id: string, lvl: number, centerY: number, x: number): void => {
    const bucket = orderedColumns.get(lvl) ?? [];
    bucket.push(id);
    orderedColumns.set(lvl, bucket);
    layerInitialCenterY.set(id, centerY);
    layerInitialX.set(id, x);
    layeredIncoming.set(id, []);
    layeredOutgoing.set(id, []);
  };

  for (const lvl of sortedLevels) {
    for (const id of columns.get(lvl) ?? []) {
      addLayerVertex(id, lvl, initialCenterY.get(id) ?? 0, initialX.get(id) ?? 0);
    }
  }

  const addLayerEdge = (source: string, target: string): void => {
    layeredEdges.push({ source, target });
    layeredOutgoing.get(source)?.push(target);
    layeredIncoming.get(target)?.push(source);
  };

  edgePairs.forEach(([source, target], edgeIndex) => {
    if (!idSet.has(source) || !idSet.has(target)) {
      return;
    }
    const sourceLevel = level.get(source) ?? 0;
    const targetLevel = level.get(target) ?? 0;
    if (sourceLevel === targetLevel) {
      // 同层边通常来自环。它没有可供分层算法优化的垂直区间，保留原有节点顺序。
      return;
    }

    const lowIsSource = sourceLevel < targetLevel;
    const lowId = lowIsSource ? source : target;
    const highId = lowIsSource ? target : source;
    const lowLevel = lowIsSource ? sourceLevel : targetLevel;
    const highLevel = lowIsSource ? targetLevel : sourceLevel;
    const lowCenter = initialCenterY.get(lowId) ?? 0;
    const highCenter = initialCenterY.get(highId) ?? 0;
    const lowX = initialX.get(lowId) ?? 0;
    const highX = initialX.get(highId) ?? 0;
    let previous = lowId;
    for (let lvl = lowLevel + 1; lvl < highLevel; lvl += 1) {
      const ratio = (lvl - lowLevel) / (highLevel - lowLevel);
      const dummyId = `__layout_dummy_${edgeIndex}_${lvl}`;
      virtualIds.add(dummyId);
      addLayerVertex(
        dummyId,
        lvl,
        lowCenter + (highCenter - lowCenter) * ratio,
        lowX + (highX - lowX) * ratio,
      );
      addLayerEdge(previous, dummyId);
      previous = dummyId;
    }
    addLayerEdge(previous, highId);
  });

  const sortedLayerIds = [...orderedColumns.keys()].sort((a, b) => a - b);
  for (const lvl of sortedLayerIds) {
    orderedColumns.get(lvl)!.sort((a, b) => {
      const centerDelta = (layerInitialCenterY.get(a) ?? 0) - (layerInitialCenterY.get(b) ?? 0);
      if (centerDelta !== 0) {
        return centerDelta;
      }
      const xDelta = (layerInitialX.get(a) ?? 0) - (layerInitialX.get(b) ?? 0);
      if (xDelta !== 0) {
        return xDelta;
      }
      return a.localeCompare(b);
    });
  }

  const layerIndexIn = (lvl: number): Map<string, number> => {
    const map = new Map<string, number>();
    (orderedColumns.get(lvl) ?? []).forEach((id, index) => map.set(id, index));
    return map;
  };

  // —— 阶段 1：中位数启发式排序，减少相邻层之间的连线交叉 ——
  // 每趟把某层按「邻接层中相连节点的位置中位数」重排；上下交替扫描多趟收敛。
  for (let sweep = 0; sweep < ORDER_SWEEPS; sweep += 1) {
    const downward = sweep % 2 === 0;
    const order = downward ? sortedLayerIds.slice(1) : [...sortedLayerIds].reverse().slice(1);
    for (const lvl of order) {
      const adjLevel = downward ? lvl - 1 : lvl + 1;
      const adjIndex = layerIndexIn(adjLevel);
      const neighborMap = downward ? layeredIncoming : layeredOutgoing;
      const arr = orderedColumns.get(lvl)!;
      const currentIndex = new Map(arr.map((id, index) => [id, index] as const));
      const keyed = arr.map((id) => {
        const neighborIndices = (neighborMap.get(id) ?? [])
          .map((neighbor) => adjIndex.get(neighbor))
          .filter((value): value is number => value !== undefined)
          .sort((a, b) => a - b);
        // 无相连邻居的节点保持原相对位置，避免被随意打散。
        const key = neighborIndices.length > 0 ? median(neighborIndices) : currentIndex.get(id)!;
        return { id, key, fallback: currentIndex.get(id)! };
      });
      keyed.sort((a, b) => (a.key !== b.key ? a.key - b.key : a.fallback - b.fallback));
      orderedColumns.set(lvl, keyed.map((entry) => entry.id));
    }
  }

  // 中位数相等时仍可能留下交叉。对每层做相邻交换，只接受能减少相邻层
  // 交叉数的交换。虚拟分段边让这里同时考虑了真实长边。
  const edgesBySource = new Map<string, string[]>();
  const edgesByTarget = new Map<string, string[]>();
  for (const edge of layeredEdges) {
    const from = edgesBySource.get(edge.source) ?? [];
    from.push(edge.target);
    edgesBySource.set(edge.source, from);
    const to = edgesByTarget.get(edge.target) ?? [];
    to.push(edge.source);
    edgesByTarget.set(edge.target, to);
  }

  const crossingDeltaForSwap = (lvl: number, leftId: string, rightId: string): number => {
    let before = 0;
    let after = 0;

    const previousIndex = layerIndexIn(lvl - 1);
    if (previousIndex.size > 0) {
      const leftSources = (edgesByTarget.get(leftId) ?? []).filter((id) => previousIndex.has(id));
      const rightSources = (edgesByTarget.get(rightId) ?? []).filter((id) => previousIndex.has(id));
      before += countOrderedPairs(leftSources, rightSources, previousIndex);
      after += countOrderedPairs(rightSources, leftSources, previousIndex);
    }

    const nextIndex = layerIndexIn(lvl + 1);
    if (nextIndex.size > 0) {
      const leftTargets = (edgesBySource.get(leftId) ?? []).filter((id) => nextIndex.has(id));
      const rightTargets = (edgesBySource.get(rightId) ?? []).filter((id) => nextIndex.has(id));
      before += countOrderedPairs(leftTargets, rightTargets, nextIndex);
      after += countOrderedPairs(rightTargets, leftTargets, nextIndex);
    }

    return after - before;
  };

  for (let sweep = 0; sweep < TRANSPOSE_SWEEPS; sweep += 1) {
    const ascending = sweep % 2 === 0;
    const order = ascending ? sortedLayerIds : [...sortedLayerIds].reverse();
    let changed = false;
    for (const lvl of order) {
      const arr = orderedColumns.get(lvl)!;
      if (arr.length < 2) {
        continue;
      }
      const start = ascending ? 0 : arr.length - 2;
      const end = ascending ? arr.length - 1 : -1;
      const step = ascending ? 1 : -1;
      for (let index = start; index !== end; index += step) {
        const leftId = arr[index];
        const rightId = arr[index + 1];
        if (crossingDeltaForSwap(lvl, leftId, rightId) < 0) {
          arr[index] = rightId;
          arr[index + 1] = leftId;
          changed = true;
        }
      }
    }
    if (!changed) {
      break;
    }
  }

  // 丢弃虚拟节点，把优化后的真实节点顺序交给后续尺寸和坐标阶段。
  for (const lvl of sortedLevels) {
    columns.set(lvl, (orderedColumns.get(lvl) ?? []).filter((id) => !virtualIds.has(id)));
  }

  // —— 列宽 / 列 X 坐标（左→右按顺序、同层等宽居中）——
  const columnWidths = new Map<number, number>();
  for (const lvl of sortedLevels) {
    let maxWidth = 0;
    for (const id of columns.get(lvl)!) {
      maxWidth = Math.max(maxWidth, getNodeSize(nodeById.get(id)!).width);
    }
    columnWidths.set(lvl, maxWidth);
  }
  const columnX = new Map<number, number>();
  let xCursor = 0;
  for (const lvl of sortedLevels) {
    columnX.set(lvl, xCursor);
    xCursor += (columnWidths.get(lvl) ?? 0) + columnGap;
  }

  // —— 阶段 2：纵向坐标分配（重心法）——
  // 先按顺序堆叠得到初始中心；再多趟把每个节点拉向相邻层中相连节点的平均高度，
  // 让有连线的节点纵向对齐，长斜线/交叉显著减少。
  const heights = new Map<string, number>();
  for (const id of ids) {
    heights.set(id, getNodeSize(nodeById.get(id)!).height);
  }
  const centerY = new Map<string, number>();
  for (const lvl of sortedLevels) {
    let yCursor = 0;
    for (const id of columns.get(lvl)!) {
      const half = (heights.get(id) ?? DEFAULT_NODE_HEIGHT) / 2;
      centerY.set(id, yCursor + half);
      yCursor += (heights.get(id) ?? DEFAULT_NODE_HEIGHT) + rowGap;
    }
  }
  for (let sweep = 0; sweep < COORD_SWEEPS; sweep += 1) {
    const downward = sweep % 2 === 0;
    const order = downward ? sortedLevels : [...sortedLevels].reverse();
    for (const lvl of order) {
      const adjLevel = downward ? lvl - 1 : lvl + 1;
      const neighborMap = downward ? incoming : outgoing;
      const arr = columns.get(lvl)!;
      const desired = new Map<string, number>();
      for (const id of arr) {
        const neighborCenters = (neighborMap.get(id) ?? [])
          .filter((neighbor) => level.get(neighbor) === adjLevel)
          .map((neighbor) => centerY.get(neighbor)!)
          .filter((value) => value !== undefined);
        if (neighborCenters.length > 0) {
          desired.set(id, mean(neighborCenters));
        }
      }
      resolveColumnCenters(arr, desired, heights, centerY, rowGap);
    }
  }

  // —— 阶段 3：压缩全宽纵向空白带，去掉重心法留下的大片中间空白 ——
  compactVerticalBands(ids, heights, centerY);

  // —— 收尾：把中心坐标换算成左上角坐标，并归一化到组件局部 (0,0) ——
  const positions = new Map<string, { x: number; y: number }>();
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const lvl of sortedLevels) {
    const colX = columnX.get(lvl) ?? 0;
    const colWidth = columnWidths.get(lvl) ?? 0;
    for (const id of columns.get(lvl)!) {
      const size = getNodeSize(nodeById.get(id)!);
      const x = colX + (colWidth - size.width) / 2;
      const y = (centerY.get(id) ?? 0) - size.height / 2;
      positions.set(id, { x, y });
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + size.width);
      maxY = Math.max(maxY, y + size.height);
    }
  }

  if (!Number.isFinite(minX)) {
    return { positions, width: 0, height: 0 };
  }
  for (const [id, pos] of positions) {
    positions.set(id, { x: pos.x - minX, y: pos.y - minY });
  }
  return { positions, width: maxX - minX, height: maxY - minY };
}

export interface AutoLayoutResult {
  positions: Record<string, { x: number; y: number }>;
  changedCount: number;
}

export interface GraphLayoutResult {
  /** 归一化到 (0,0) 原点的局部坐标(左上角)。 */
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

/**
 * 把一组节点 + 有向边(edgePairs)按 Sugiyama 分层 + 多连通分量 shelf 打包,
 * 返回归一化到 (0,0) 的局部坐标与整体 bbox。
 * 画布「整理」(computeAutoLayout)与导入互动影游(组内布局)共用此引擎。
 */
export interface LayoutGraphOptions {
  /** 列间距(横向);默认 COLUMN_GAP。 */
  columnGap?: number;
  /** 行间距(纵向);默认 ROW_GAP。 */
  rowGap?: number;
}

export function layoutGraph(
  nodes: CanvasNode[],
  edgePairs: Array<[string, string]>,
  opts: LayoutGraphOptions = {},
): GraphLayoutResult {
  if (nodes.length === 0) {
    return { positions: new Map(), width: 0, height: 0 };
  }
  const columnGap = opts.columnGap ?? COLUMN_GAP;
  const rowGap = opts.rowGap ?? ROW_GAP;

  const components = computeComponents(nodes, edgePairs);
  // 排序按"原始位置左上 → 右下"，让整理后的相对顺序贴近用户的心智位置。
  components.sort((a, b) => {
    const aMin = Math.min(...a.map((node) => node.position.y));
    const bMin = Math.min(...b.map((node) => node.position.y));
    if (aMin !== bMin) {
      return aMin - bMin;
    }
    const aX = Math.min(...a.map((node) => node.position.x));
    const bX = Math.min(...b.map((node) => node.position.x));
    return aX - bX;
  });

  // 先对每个连通分量内部做布局，拿到各自的 bbox。
  const laidOut = components.map((component) => ({
    component,
    layout: layoutComponent(component, edgePairs, columnGap, rowGap),
  }));

  // 估算 shelf 打包的目标条带宽度：按总面积 + 期望宽高比反推，并保证至少
  // 能容纳最宽的单个分量。
  const totalArea = laidOut.reduce(
    (acc, item) => acc + item.layout.width * item.layout.height,
    0,
  );
  const widestComponent = laidOut.reduce(
    (acc, item) => Math.max(acc, item.layout.width),
    0,
  );
  const idealStripWidth = totalArea > 0
    ? Math.sqrt(totalArea * TARGET_PAGE_ASPECT)
    : 0;
  const stripWidth = Math.max(idealStripWidth, widestComponent);

  // Shelf 打包：从左到右往当前行塞，超出 stripWidth 就换下一行。
  const sizeById = new Map(nodes.map((n) => [n.id, getNodeSize(n)] as const));
  const positions = new Map<string, { x: number; y: number }>();
  let rowXCursor = 0;
  let rowYCursor = 0;
  let currentRowMaxHeight = 0;
  let boundX = 0;
  let boundY = 0;
  for (const { layout } of laidOut) {
    if (rowXCursor > 0 && rowXCursor + layout.width > stripWidth) {
      rowYCursor += currentRowMaxHeight + COMPONENT_GAP_Y;
      rowXCursor = 0;
      currentRowMaxHeight = 0;
    }
    for (const [id, pos] of layout.positions) {
      const x = rowXCursor + pos.x;
      const y = rowYCursor + pos.y;
      positions.set(id, { x, y });
      const size = sizeById.get(id) ?? { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT };
      boundX = Math.max(boundX, x + size.width);
      boundY = Math.max(boundY, y + size.height);
    }
    rowXCursor += layout.width + COMPONENT_GAP_X;
    currentRowMaxHeight = Math.max(currentRowMaxHeight, layout.height);
  }

  return { positions, width: boundX, height: boundY };
}

export function computeAutoLayout(
  nodes: CanvasNode[],
  edges: CanvasEdge[]
): AutoLayoutResult {
  const topLevelNodes = nodes.filter((node) => !node.parentId);
  if (topLevelNodes.length === 0) {
    return { positions: {}, changedCount: 0 };
  }

  const topLevelIds = new Set(topLevelNodes.map((node) => node.id));
  const edgePairs: Array<[string, string]> = [];
  for (const edge of edges) {
    if (topLevelIds.has(edge.source) && topLevelIds.has(edge.target)) {
      edgePairs.push([edge.source, edge.target]);
    }
  }

  const anchorX = topLevelNodes.reduce(
    (acc, node) => Math.min(acc, node.position.x),
    Number.POSITIVE_INFINITY
  );
  const anchorY = topLevelNodes.reduce(
    (acc, node) => Math.min(acc, node.position.y),
    Number.POSITIVE_INFINITY
  );
  const baseX = Number.isFinite(anchorX) ? anchorX : 0;
  const baseY = Number.isFinite(anchorY) ? anchorY : 0;

  const { positions: local } = layoutGraph(topLevelNodes, edgePairs);
  const positions: Record<string, { x: number; y: number }> = {};
  for (const [id, pos] of local) {
    positions[id] = { x: baseX + pos.x, y: baseY + pos.y };
  }

  let changedCount = 0;
  const nodeMap = new Map(topLevelNodes.map((node) => [node.id, node] as const));
  for (const [id, pos] of Object.entries(positions)) {
    const node = nodeMap.get(id);
    if (!node) {
      continue;
    }
    if (Math.round(node.position.x) !== Math.round(pos.x)
      || Math.round(node.position.y) !== Math.round(pos.y)) {
      changedCount += 1;
    }
  }

  return { positions, changedCount };
}
