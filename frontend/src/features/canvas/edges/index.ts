// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import type { EdgeTypes } from '@xyflow/react';

import { CANVAS_DEFAULT_EDGE_TYPE } from '../application/canvasDragPreview';
import { DisconnectableEdge } from './DisconnectableEdge';
import { StoryChoiceEdge } from './StoryChoiceEdge';
import { STORY_CHOICE_EDGE_TYPE } from '@/features/canvas/story/storyTypes';

export const edgeTypes: EdgeTypes = {
  [CANVAS_DEFAULT_EDGE_TYPE]: DisconnectableEdge,
  [STORY_CHOICE_EDGE_TYPE]: StoryChoiceEdge,
};
