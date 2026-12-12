// SPDX-License-Identifier: Elastic-2.0
import { useId, useState, type ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface GenerationToolsProps {
  primary: ReactNode;
  children: ReactNode;
  expanded: boolean;
  configured: boolean;
}

/** Keep the prompt mounted while disclosing extra controls on the canvas. */
export function GenerationTools({ primary, children, expanded, configured }: GenerationToolsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const optionsId = useId();
  const label = t('node.operationPanel.options');
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 pl-3 pr-10 pt-2">
        {primary}
        {!expanded && (
          <button
            type="button"
            className="nodrag relative ml-auto inline-flex size-7 items-center justify-center rounded-full text-text-dark/80 transition-colors hover:bg-text-dark/[0.07] focus-visible:ring-2 focus-visible:ring-[rgb(var(--accent-rgb))] aria-expanded:bg-text-dark/[0.09] aria-expanded:text-text-dark"
            title={label}
            aria-label={label}
            aria-expanded={open}
            aria-controls={optionsId}
            onClick={() => setOpen((current) => !current)}
          >
            <SlidersHorizontal className="size-4" aria-hidden />
            {configured && !open && <span aria-hidden className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-[rgb(var(--accent-rgb))]" />}
          </button>
        )}
      </div>
      <div id={optionsId} hidden={!expanded && !open}>
        {(open || expanded) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-1">
            {children}
          </div>
        )}
      </div>
    </>
  );
}
