// SPDX-License-Identifier: Elastic-2.0
import { useRef, useState, type ReactNode } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCanvasStore } from '@/stores/canvasStore';
import { canvasNodesById } from '../core/graphLookup';
import { selectNodeExclusively } from '../application/nodeSelection';
import { NodeHeader } from './NodeHeader';
import { CANVAS_NODE_PANEL_SURFACE_CLASS, canvasNodeFrameClass } from './nodeFrameStyles';

interface NodeSummaryCardProps {
  nodeId: string;
  title: string;
  icon: ReactNode;
  selected?: boolean;
  size: { width: number; height: number };
  onTitleChange?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
  renderDetails: () => ReactNode;
}

/** The graph owns the card and its handles. Editing never changes their bounds. */
export function NodeSummaryCard({
  nodeId, title, icon, selected, size, onTitleChange, onOpenChange, children, renderDetails,
}: NodeSummaryCardProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // NodeProps.width/height also include cached measurements of legacy forms.
  // Respect explicit user resizing, without using that cache as a minimum size.
  const width = useCanvasStore((s) => canvasNodesById(s.nodes).get(nodeId)?.width);
  const height = useCanvasStore((s) => canvasNodesById(s.nodes).get(nodeId)?.height);
  const setDetailsOpen = (next: boolean) => {
    if (next) selectNodeExclusively(nodeId);
    onOpenChange?.(next);
    setOpen(next);
  };
  const label = t('node.operationPanel.details');
  return (
    <div
      data-slot="node-summary"
      className={`group relative flex flex-col gap-2 rounded-[var(--node-radius)] border px-3 pb-3 pt-2 text-text-dark ${CANVAS_NODE_PANEL_SURFACE_CLASS} ${canvasNodeFrameClass({ selected })}`}
      style={{ width: width ?? size.width, height: height ?? size.height }}
      onDoubleClick={(event) => {
        if ((event.target as Element).closest('button, input, .react-flow__handle')) return;
        event.stopPropagation();
        if (!open) trigger.current?.click();
      }}
    >
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          // UiSelect renders its options in a body portal. Treat only listboxes
          // owned by this editor as inside, so a selection does not dismiss it.
          if (!next) {
            const event = details.event;
            const target = event instanceof FocusEvent ? event.relatedTarget : event.target;
            const menu = target instanceof Element ? target.closest('[role="listbox"]') : null;
            if (menu?.id && Array.from(panel.current?.querySelectorAll('[aria-controls]') ?? [])
              .some((control) => control.getAttribute('aria-controls') === menu.id)) {
              details.cancel();
              return;
            }
          }
          setDetailsOpen(next);
        }}
      >
        <div className="flex shrink-0 items-center gap-1">
          <NodeHeader
            className="min-w-0 flex-1"
            icon={icon}
            titleText={title}
            titleClassName="!max-w-full font-medium"
            toneClassName={selected ? 'text-[rgb(var(--accent-rgb))]' : 'text-text-dark'}
            editable={Boolean(onTitleChange)}
            onTitleChange={onTitleChange}
          />
          <PopoverTrigger
            ref={trigger}
            type="button"
            title={label}
            aria-label={label}
            className="nodrag -mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-dark/60 hover:bg-text-dark/[0.07] hover:text-text-dark focus-visible:ring-2 focus-visible:ring-[rgb(var(--accent-rgb))]"
            onClick={(event) => event.stopPropagation()}
          >
            <ChevronRight className="size-4" aria-hidden />
          </PopoverTrigger>
        </div>
        <PopoverContent
          ref={panel}
          aria-label={title}
          side="right"
          align="start"
          sideOffset={16}
          initialFocus={false}
          className="canvas-node-transient-ui nodrag nopan nowheel ui-scrollbar flex max-h-[min(72vh,var(--available-height))] w-[min(420px,calc(100vw-2rem))] flex-col gap-0 overflow-y-auto overscroll-contain rounded-[var(--ui-radius-xl)] bg-[var(--ui-surface-modal)] p-0 text-text-dark shadow-[var(--ui-shadow-panel)]"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => { if (event.key !== 'Escape') event.stopPropagation(); }}
        >
          <div className="sticky top-0 z-10 flex shrink-0 items-center gap-2 border-b border-[var(--ui-border-soft)] bg-[var(--ui-surface-modal)] px-4 py-2">
            {icon}
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
            <button
              type="button"
              aria-label={t('node.operationPanel.collapse')}
              className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-dark/70 hover:bg-text-dark/[0.07] hover:text-text-dark"
              onClick={() => setDetailsOpen(false)}
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
          {open && renderDetails()}
        </PopoverContent>
      </Popover>
      {children}
    </div>
  );
}
