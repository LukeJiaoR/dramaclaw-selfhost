// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { useId, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { BuiltinProvider } from "@/lib/queries/model-gateway";

const maxModels = 4096;
const checkboxStyle =
  "size-3.5 shrink-0 cursor-pointer accent-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default";

function useModelSelection(models: string[]) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const query = search.trim().toLowerCase();
  const visible = query ? models.filter((model) => model.toLowerCase().includes(query)) : models;

  function toggle(names: string[], checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (const name of names) {
        if (checked) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  }

  function reset() {
    setSearch("");
    setSelected(new Set());
  }

  return { search, setSearch, visible, selected, toggle, reset };
}

function ModelSearch({ search, setSearch }: ReturnType<typeof useModelSelection>) {
  const { t } = useTranslation();
  const label = t("settings.modelConfig.builtin.findModel");
  return (
    <div className="relative min-w-28 flex-1">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        className="h-8 pl-8 text-xs md:text-xs"
        value={search}
        aria-label={label}
        placeholder={label}
        onChange={(event) => setSearch(event.target.value)}
      />
    </div>
  );
}

export function ProviderModelList({
  provider,
  assigned,
  onChange,
}: {
  provider: BuiltinProvider;
  assigned: Set<string>;
  onChange: (data: Pick<BuiltinProvider, "models" | "excludedModels">) => void;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("settings.modelConfig.builtin." + key);
  const [open, setOpen] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const { models, excludedModels = [] } = provider;
  const removed = showRemoved && excludedModels.length > 0;
  const source = removed ? excludedModels : models;
  const destination = removed ? models : excludedModels;
  const selection = useModelSelection(source);
  const { visible, selected, toggle, reset } = selection;
  const action = removed ? tr("restore") : tr("remove");
  const id = useId();
  const allChecked = visible.length > 0 && visible.every((model) => selected.has(model));
  const count = selected.size || visible.length;
  const tooMany = count + destination.length > maxModels;
  const batchLabel = selected.size
    ? tr(removed ? "restoreSelected" : "removeSelected")
    : selection.search.trim()
      ? tr(removed ? "restoreMatches" : "removeMatches")
      : tr(removed ? "restoreAll" : "removeAll");

  function move(names: Set<string>) {
    const remaining = source.filter((name) => !names.has(name));
    const next = [...destination, ...source.filter((name) => names.has(name))];
    onChange(
      removed
        ? { models: next, excludedModels: remaining }
        : { models: remaining, excludedModels: next },
    );
    toggle([...names], false);
    if (removed && !remaining.length) {
      setShowRemoved(false);
      reset();
    }
  }

  return (
    <div className="min-w-0 text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="flex w-full flex-wrap items-center gap-2 rounded-md py-1 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen(!open)}
      >
        {tr("manageModels")}
        <span className="font-normal tabular-nums text-muted-foreground">
          {tr("models")} {models.length}
          {excludedModels.length > 0 && " · " + tr("removed") + " " + excludedModels.length}
        </span>
        <ChevronDown aria-hidden className={"ml-auto size-4 " + (open ? "rotate-180" : "")} />
      </button>
      {open && (
        <div id={id} className="mt-2 grid min-w-0 gap-2 border-b border-border pb-3">
          <p className="leading-relaxed text-muted-foreground">{tr("removeHint")}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <ModelSearch {...selection} />
            {excludedModels.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant={removed ? "secondary" : "outline"}
                aria-pressed={removed}
                onClick={() => {
                  setShowRemoved(!removed);
                  reset();
                }}
              >
                {tr("removed")} {excludedModels.length}
              </Button>
            )}
          </div>
          <div className="min-w-0 overflow-hidden rounded-md border border-border bg-background/40">
            <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border bg-muted/50 px-2 py-1">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className={checkboxStyle}
                  checked={allChecked}
                  disabled={!visible.length}
                  onChange={(e) => toggle(visible, e.target.checked)}
                />
                {tr("selectAll")}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-xs"
                disabled={tooMany || !count}
                onClick={() => move(selected.size ? selected : new Set(visible))}
              >
                {batchLabel} {count}
              </Button>
            </div>
            <ul
              aria-label={removed ? tr("removed") : tr("models")}
              className="ui-scrollbar max-h-48 min-w-0 divide-y divide-border overflow-y-auto overscroll-contain px-2"
            >
              {visible.map((model) => (
                <li key={model} className="flex min-w-0 items-center gap-1.5 py-1">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      className={checkboxStyle}
                      checked={selected.has(model)}
                      onChange={(e) => toggle([model], e.target.checked)}
                    />
                    <span className="min-w-0 break-all font-mono">{model}</span>
                  </label>
                  {assigned.has(model) && <span className="text-muted-foreground">{tr("inUse")}</span>}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={destination.length >= maxModels}
                    className="shrink-0 text-xs"
                    aria-label={action + " " + model}
                    onClick={() => move(new Set([model]))}
                  >
                    {action}
                  </Button>
                </li>
              ))}
              {!visible.length && (
                <li className="px-1 py-3 text-center text-muted-foreground">{tr("noModels")}</li>
              )}
            </ul>
          </div>
          {tooMany && (
            <p role="alert" className="text-destructive">
              {tr("listLimit")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function ModelSyncDialog({
  provider,
  candidates,
  onCancel,
  onAdd,
}: {
  provider: BuiltinProvider;
  candidates: string[];
  onCancel: () => void;
  onAdd: (selected: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("settings.modelConfig.builtin." + key);
  const existing = new Set(provider.models);
  const removed = new Set(provider.excludedModels);
  const selection = useModelSelection(candidates);
  const { visible, selected, toggle } = selection;
  const fresh = visible.filter((model) => !existing.has(model) && !removed.has(model));
  const allChecked = fresh.length > 0 && fresh.every((model) => selected.has(model));
  const tooMany = existing.size + selected.size > maxModels;
  const ordered = [
    ...fresh,
    ...visible.filter((m) => removed.has(m)),
    ...visible.filter((m) => existing.has(m)),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="flex max-h-[86dvh] min-w-0 flex-col gap-3 overflow-hidden sm:max-w-lg">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="break-words text-sm">
            {tr("syncTitle")} · {provider.name}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">{tr("syncHint")}</DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <ModelSearch {...selection} />
          <label className="flex cursor-pointer items-center gap-1.5 text-xs">
            <input
              type="checkbox"
              className={checkboxStyle}
              checked={allChecked}
              disabled={!fresh.length}
              onChange={(e) => toggle(fresh, e.target.checked)}
            />
            {tr("selectNew")} ({fresh.length})
          </label>
        </div>
        <ul className="ui-scrollbar max-h-[48dvh] min-h-0 divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border text-xs">
          {ordered.map((model) => (
            <li key={model}>
              <label className="flex min-w-0 cursor-pointer items-center gap-2 px-3 py-2.5 hover:bg-muted has-disabled:cursor-default has-disabled:text-muted-foreground">
                <input
                  type="checkbox"
                  className={checkboxStyle}
                  aria-label={model}
                  disabled={existing.has(model)}
                  checked={existing.has(model) || selected.has(model)}
                  onChange={(e) => toggle([model], e.target.checked)}
                />
                <span className="min-w-0 flex-1 break-all font-mono">{model}</span>
                {existing.has(model) ? (
                  <span>{tr("listed")}</span>
                ) : removed.has(model) ? (
                  <span className="text-muted-foreground">{tr("removed")}</span>
                ) : null}
              </label>
            </li>
          ))}
          {!ordered.length && (
            <li className="px-1 py-4 text-center text-muted-foreground">{tr("noModels")}</li>
          )}
        </ul>
        {tooMany && (
          <p role="alert" className="text-xs text-destructive">
            {tr("listLimit")}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Button variant="outline" type="button" size="sm" onClick={onCancel}>
            {tr("cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            className="bg-primary text-primary-foreground hover:bg-primary/90"
            disabled={!selected.size || tooMany}
            onClick={() => onAdd(selected)}
          >
            {tr("addSelected")} ({selected.size})
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
