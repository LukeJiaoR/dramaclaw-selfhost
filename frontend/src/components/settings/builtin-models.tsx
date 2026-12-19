// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, Plus, Search, Trash2, SlidersHorizontal, Server, Workflow } from "lucide-react";

import { ModelSyncDialog, ProviderModelList } from "@/components/settings/provider-model-list";
import { ModelNameInput } from "@/components/settings/channel-model-input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FEATURE_MODEL_PRODUCT_GROUPS } from "@/lib/feature-models";
import {
  saveBuiltinConfig,
  testBuiltinProvider,
  type BuiltinConfig,
  type BuiltinProvider,
  type ModelBinding,
  type ProviderInput,
} from "@/lib/queries/model-gateway";

const purposes = [
  "agent",
  "text",
  "vision",
  "image",
  "storyboard_image",
  "video",
  "tts",
  "music",
  "embedding",
];
// Extra models used by direct routes outside the legacy product groups.
const extraFeatures: Record<string, boolean> = {
  COGNEE_LLM_MODEL: false,
  KEYFRAME_PROMPT_MODEL: false,
  SCENE_OVERLAP_ANALYSIS_MODEL: true,
  SCENE_SPATIAL_CONTRACT_MODEL: true,
};
const protocols: Record<string, string> = {
  openai: "OpenAI",
  mimo_chat_audio: "MiMo Chat Audio",
  volcengine_omni: "Volcengine Ark",
  veo3: "Google Veo",
  comfyui_native: "ComfyUI",
  autodl_comfyui_h3: "AutoDL H3",
};
const examples: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  mimo_chat_audio: "https://api.xiaomimimo.com/v1",
  volcengine_omni: "https://ark.cn-beijing.volces.com/api/v3",
  veo3: "https://generativelanguage.googleapis.com/v1beta",
  comfyui_native: "http://127.0.0.1:8188",
};
const routeGrid =
  "grid min-w-0 gap-1.5 @md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1.55fr)] @md:items-center @md:gap-3";
const selectStyle =
  "h-8 w-full min-w-0 truncate rounded-md border border-input bg-transparent dark:bg-input/30 px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
const labelStyle = "grid min-w-0 gap-1 text-xs font-medium";
type Draft = BuiltinProvider & { apiKey?: string; workflowText?: string };

function newProvider(): Draft {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  return {
    id,
    name: "",
    protocol: "openai",
    baseUrl: "",
    models: [],
    hasKey: false,
    hasWorkflow: false,
  };
}

function inputFor(p: Draft): ProviderInput {
  const { id, name, alternateNames, protocol, baseUrl, models, apiKey } = p;
  const workflow =
    protocol === "comfyui_native" && p.workflowText?.trim() ? JSON.parse(p.workflowText) : undefined;
  const voice = protocol === "mimo_chat_audio" ? p.voice : undefined;
  return {
    id,
    voice,
    alternateNames,
    name: name.trim(),
    protocol,
    baseUrl: baseUrl.trim(),
    models,
    excludedModels: p.excludedModels,
    apiKey,
    workflow,
  };
}

function providerLabel(provider: Draft, fallback: string) {
  const name = provider.name.trim() || fallback;
  const aliases = provider.alternateNames?.filter((alias) => alias !== name);
  return aliases?.length ? name + " · " + aliases.join(" / ") : name;
}

function removeBindings(bindings: Record<string, ModelBinding>, id: string) {
  return Object.fromEntries(Object.entries(bindings).filter(([, b]) => b.providerId !== id));
}

export function BuiltinModels({
  config,
  active,
  onSaved,
}: {
  config: BuiltinConfig;
  active: boolean;
  onSaved: () => unknown;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("settings.modelConfig.builtin." + key);
  const prefix = useId();
  const [snapshot, setSnapshot] = useState(config);
  const [providers, setProviders] = useState<Draft[]>(() =>
    config.providers.length ? config.providers : [newProvider()],
  );
  const [section, setSection] = useState(config.providers.length ? "defaults" : "provider");
  const [index, setIndex] = useState(0);
  const [search, setSearch] = useState("");
  const [bindings, setBindings] = useState(config.bindings);
  const [overrides, setOverrides] = useState(config.overrides);
  const [dimensions, setDimensions] = useState(String(config.embeddingDimensions));
  const [discovered, setDiscovered] = useState<string[] | null>(null);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const current = providers[index];
  const query = search.trim().toLowerCase();
  const matches = providers
    .map((p, i) => ({ p, i, label: providerLabel(p, tr("provider") + " " + (i + 1)) }))
    .filter(
      ({ p, label }) =>
        !query ||
        [label, protocols[p.protocol], ...p.models].some((text) => text?.toLowerCase().includes(query)),
    );
  const previous = (p: Draft) => snapshot.providers.find((old) => old.id === p.id);
  const changed = (p: Draft) => {
    const old = previous(p);
    return old && (old.baseUrl !== p.baseUrl.trim().replace(/\/+$/, "") || old.protocol !== p.protocol);
  };
  const needsKey = (p: Draft) => changed(p) && p.hasKey && p.apiKey === undefined;
  const agent = providers.find((p) => p.id === bindings.agent?.providerId);
  const assignedCount = purposes.filter((key) => bindings[key]?.model.trim()).length;
  const groups = FEATURE_MODEL_PRODUCT_GROUPS.map((group) => ({
    ...group,
    features: group.features.filter((f) => !["HERMES", "COGNEE"].includes(f.id)),
  })).filter((group) => group.features.length);
  const knownOverrides = new Set(
    groups.flatMap((group) => group.features.map(({ id }) => id + "_MODEL")),
  );
  const additional = Object.keys({ ...extraFeatures, ...overrides }).filter(
    (key) => !knownOverrides.has(key) && key !== "HERMES_MODEL",
  );

  function showProvider(p: Draft) {
    setSearch("");
    setIndex(providers.indexOf(p));
    setSection("provider");
  }

  function resetNotice() {
    setMessage("");
    setError("");
    setDeleting(false);
  }

  function patch(data: Partial<Draft>) {
    resetNotice();
    setProviders((list) => list.map((p) => (p.id === current.id ? { ...p, ...data } : p)));
  }

  function drop() {
    const rest = providers.filter((p) => p.id !== current.id);
    setProviders(rest.length ? rest : [newProvider()]);
    setIndex(0);
    setSearch("");
    setBindings(removeBindings(bindings, current.id));
    setOverrides(removeBindings(overrides, current.id));
    resetNotice();
  }

  function reset(saved: BuiltinConfig) {
    setSnapshot(saved);
    setBindings(saved.bindings);
    setOverrides(saved.overrides);
    setProviders(saved.providers.length ? saved.providers : [newProvider()]);
    setDimensions(String(saved.embeddingDimensions));
    setIndex(
      Math.max(
        0,
        saved.providers.findIndex((p) => p.id === current.id),
      ),
    );
    setSearch("");
    resetNotice();
  }

  async function run(action: "test" | "agent" | "save") {
    resetNotice();
    const chosen = action === "agent" ? agent : current;
    if (!chosen) return;
    const check = action === "save" ? providers : [chosen];
    const invalid = check.find((p) => !p.name.trim() || !/^https?:\/\//i.test(p.baseUrl.trim()));
    if (invalid) {
      showProvider(invalid);
      setError(tr("invalid"));
      return;
    }
    const missing = check.find(needsKey);
    if (missing) {
      showProvider(missing);
      setError(tr("keyChanged"));
      return;
    }
    setPending(action);
    try {
      if (action === "save") {
        const all = [...Object.entries(bindings), ...Object.entries(overrides)];
        const incomplete = all.find(([key, binding]) => {
          const provider = providers.find((p) => p.id === binding.providerId);
          return (
            !binding.model.trim() ||
            !provider ||
            !config.protocols[provider.protocol]?.includes(key in overrides ? "text" : key)
          );
        });
        if (!Object.keys(bindings).length || incomplete) {
          setSection(incomplete && incomplete[0] in overrides ? "advanced" : "defaults");
          setError(tr("incomplete"));
          return;
        }
        const missingWorkflow = providers.find(
          (p) =>
            p.protocol === "comfyui_native" && !p.workflowText?.trim() && (!p.hasWorkflow || changed(p)),
        );
        if (missingWorkflow) {
          showProvider(missingWorkflow);
          setError(tr("workflow"));
          return;
        }
        const saved = await saveBuiltinConfig({
          revision: snapshot.revision,
          providers: providers.map(inputFor),
          bindings,
          overrides,
          aliases:
            snapshot.aliases &&
            Object.fromEntries(
              Object.entries(snapshot.aliases).filter(([, b]) =>
                providers.some(
                  (p) => p.id === b.providerId && config.protocols[p.protocol]?.includes(b.capability),
                ),
              ),
            ),
          embeddingDimensions: Number(dimensions),
        });
        reset(saved);
        setMessage(tr("saved"));
        onSaved();
      } else {
        if (action === "agent") {
          await testBuiltinProvider(inputFor(chosen), bindings.agent.model.trim());
          setMessage(tr("agentOk"));
        } else {
          // Preview the whole upstream list. Only explicit selections can restore removed IDs.
          const result = await testBuiltinProvider({ ...inputFor(chosen), excludedModels: [] });
          if (result.models?.length) setDiscovered([...new Set(result.models)]);
          else setMessage(tr("connectedEmpty"));
        }
      }
    } catch (e) {
      if (e instanceof Error && e.message === "409") onSaved();
      setError(
        e instanceof SyntaxError
          ? tr("workflow")
          : e instanceof Error && e.message === "409"
            ? tr("stale")
            : action === "save"
              ? tr("invalid")
              : tr("failed"),
      );
    } finally {
      setPending("");
    }
  }

  function row(key: string, label: string, feature = false, vision = false) {
    const values = feature ? overrides : bindings;
    const setValues = feature ? setOverrides : setBindings;
    const binding = values[key];
    const provider = providers.find((p) => p.id === binding?.providerId);
    const inherited = feature
      ? bindings[vision ? "vision" : "text"]
      : key === "storyboard_image"
        ? bindings.image
        : undefined;
    const supports = (p: Draft) => config.protocols[p.protocol]?.includes(feature ? "text" : key);
    const incomplete = !!binding && (!binding.model.trim() || !provider || !supports(provider));
    const choices = providers.filter(supports);
    const unavailable = providers.filter((p) => !supports(p));
    const update = (providerId: string, model = "") => {
      resetNotice();
      const next = { ...values };
      if (providerId)
        next[key] = binding?.providerId === providerId ? { ...binding, model } : { providerId, model };
      else delete next[key];
      setValues(next);
    };
    return (
      <div key={key} className={routeGrid}>
        <label className="text-xs font-medium" htmlFor={prefix + key}>
          {label}
        </label>
        <select
          id={prefix + key}
          className={selectStyle}
          value={binding?.providerId ?? ""}
          aria-invalid={incomplete && !!error}
          title={provider ? providerLabel(provider, tr("provider")) : undefined}
          onChange={(e) => {
            const target = providers.find((p) => p.id === e.target.value);
            update(e.target.value, target?.models.length === 1 ? target.models[0] : "");
          }}
        >
          <option value="">{feature || key === "storyboard_image" ? tr("inherit") : tr("unset")}</option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {providerLabel(p, tr("provider"))}
            </option>
          ))}
          {unavailable.length > 0 && (
            <optgroup label={tr("unsupported")}>
              {unavailable.map((p) => (
                <option disabled key={p.id} value={p.id}>
                  {providerLabel(p, tr("provider"))} · {protocols[p.protocol] ?? p.protocol}
                </option>
              ))}
            </optgroup>
          )}
          {binding && !providers.some((p) => p.id === binding.providerId) && (
            <option disabled value={binding.providerId}>
              {tr("incompatible")}
            </option>
          )}
        </select>
        <ModelNameInput
          key={provider?.id ?? "unassigned"}
          label={label + " " + tr("model")}
          placeholder={binding ? tr("model") : inherited?.model || tr("unset")}
          models={provider?.models ?? []}
          disabled={!binding}
          value={binding?.model ?? ""}
          className="min-w-0 text-xs md:text-xs"
          onChange={(value) => {
            if (binding) update(binding.providerId, value);
          }}
        />
      </div>
    );
  }

  const columns = (
    <div
      className={routeGrid + " hidden px-0.5 text-xs font-medium text-muted-foreground @md:grid"}
      aria-hidden
    >
      <span>{section === "advanced" ? tr("feature") : tr("purpose")}</span>
      <span>{tr("provider")}</span>
      <span>{tr("model")}</span>
    </div>
  );
  const panels = [
    { id: "defaults", icon: SlidersHorizontal, count: assignedCount + "/" + purposes.length },
    { id: "provider", icon: Server, count: String(providers.filter((p) => p.name).length) },
    {
      id: "advanced",
      icon: Workflow,
      count: String(Object.keys(overrides).filter((key) => key !== "HERMES_MODEL").length),
    },
  ];
  return (
    <fieldset
      disabled={!!pending}
      className="@container flex min-h-0 min-w-0 flex-1 flex-col text-foreground"
    >
      {discovered && (
        <ModelSyncDialog
          provider={current}
          candidates={discovered}
          onCancel={() => setDiscovered(null)}
          onAdd={(selected) => {
            const models = [...current.models, ...selected];
            patch({
              models,
              excludedModels: current.excludedModels?.filter((model) => !selected.has(model)),
            });
            setDiscovered(null);
            setMessage(
              t("settings.modelConfig.builtin.connected", {
                total: models.length,
                added: selected.size,
              }),
            );
          }}
        />
      )}
      <Tabs
        className="min-h-0 flex-1 gap-0"
        value={section}
        onValueChange={(value) => {
          setSection(String(value));
          resetNotice();
        }}
      >
        <div className="shrink-0 px-3 pt-3 @md:flex @md:flex-row-reverse @md:items-center @md:justify-between @md:px-5 @md:pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium @md:sr-only">{t("settings.modelConfig.title")}</h3>
            <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
              {active && <Check className="size-3.5" aria-hidden />}
              {t("settings.modelConfig.modes.builtin")}
            </span>
          </div>
          <TabsList
            aria-label={t("settings.modelConfig.title")}
            variant="line"
            className="mt-2 flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto @md:mt-0 @md:max-w-full"
          >
            {panels.map(({ id, icon: Icon, count }) => (
              <TabsTrigger
                key={id}
                value={id}
                aria-label={tr(id)}
                className="h-9 min-w-0 flex-none gap-1.5 px-2 text-xs @md:px-3"
              >
                <Icon className="hidden size-3.5 @md:block" aria-hidden />
                {tr(id)}
                <span className="hidden text-xs tabular-nums text-muted-foreground @sm:inline">
                  {count}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent
          value="defaults"
          className="ui-scrollbar min-h-0 min-w-0 overflow-y-auto px-3 py-3 @md:px-5"
        >
          <div className="grid min-w-0 gap-3 @md:gap-1.5">
            <p className="mb-1 text-xs leading-relaxed text-muted-foreground">{tr("hint")}</p>
            {columns}
            {purposes.map((key) => row(key, tr(key)))}
            {bindings.embedding && (
              <label className="flex flex-wrap items-center gap-2 text-xs @md:justify-end">
                {tr("dimensions")}
                <Input
                  type="number"
                  className="w-28"
                  min={1}
                  max={65536}
                  value={dimensions}
                  onChange={(e) => {
                    resetNotice();
                    setDimensions(e.target.value);
                  }}
                />
              </label>
            )}
            {agent && bindings.agent.model.trim() && (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => run("agent")}>
                  {pending === "agent" && (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                  )}
                  {tr("probe")}
                </Button>
                <span className="text-xs text-muted-foreground">{tr("cost")}</span>
              </div>
            )}
          </div>
        </TabsContent>
        <TabsContent
          value="provider"
          className="ui-scrollbar min-h-0 min-w-0 overflow-y-auto px-3 py-3 @md:px-5"
        >
          <div className="grid min-w-0 gap-3 @2xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.2fr)]">
            <div className="flex min-w-0 flex-col gap-2">
              {providers.length === 1 && (
                <p className="text-xs leading-relaxed text-muted-foreground">{tr("intro")}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {providers.length > 1 && (
                  <div className="relative min-w-32 flex-1">
                    <Search
                      aria-hidden
                      className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      type="search"
                      className="h-8 pl-8 text-xs"
                      aria-label={tr("search")}
                      placeholder={tr("search")}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={providers.some((p) => !p.name.trim() && !p.baseUrl.trim())}
                  onClick={() => {
                    resetNotice();
                    setSearch("");
                    setIndex(providers.length);
                    setProviders([...providers, newProvider()]);
                  }}
                >
                  <Plus aria-hidden />
                  {tr("add")}
                </Button>
              </div>
              {providers.length > 1 && (
                <div
                  role="group"
                  aria-label={tr("provider")}
                  className="ui-scrollbar grid max-h-48 min-w-0 grid-cols-1 content-start gap-1 overflow-y-auto overscroll-contain p-0.5 @sm:grid-cols-2 @2xl:max-h-[min(62vh,480px)] @2xl:grid-cols-1"
                >
                  {matches.map(({ p, i, label }) => (
                    <button
                      type="button"
                      key={p.id}
                      title={label}
                      aria-pressed={i === index}
                      className="flex w-full min-w-0 items-center gap-1.5 rounded-md border border-transparent px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-input aria-pressed:bg-muted @3xl:h-9 @3xl:py-0"
                      onClick={() => {
                        resetNotice();
                        setIndex(i);
                        setSearch("");
                      }}
                    >
                      <span className="grid min-w-0 flex-1 gap-0.5 @3xl:flex @3xl:items-center @3xl:gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium">{label}</span>
                          {i === index && <Check aria-hidden className="size-3.5 shrink-0" />}
                        </span>
                        <span className="truncate text-xs tabular-nums text-muted-foreground @3xl:ml-auto @3xl:max-w-[45%] @3xl:shrink-0">
                          {protocols[p.protocol] ?? p.protocol} · {tr("models")} {p.models.length}
                        </span>
                      </span>
                    </button>
                  ))}
                  {!matches.length && (
                    <p
                      role="status"
                      className="col-span-full py-2 text-center text-xs text-muted-foreground"
                    >
                      {tr("noMatch")}
                    </p>
                  )}
                </div>
              )}
            </div>
            <div
              key={current.id}
              className="grid min-w-0 content-start gap-3 self-start rounded-lg border border-border bg-card/40 p-3"
            >
              {(current.models.length > 0 || !!current.excludedModels?.length) && (
                <ProviderModelList
                  provider={current}
                  assigned={
                    new Set(
                      [
                        ...Object.values(bindings),
                        ...Object.values(overrides),
                        ...Object.values(snapshot.aliases ?? {}),
                      ]
                        .filter((b) => b.providerId === current.id)
                        .map((b) => b.model.trim()),
                    )
                  }
                  onChange={patch}
                />
              )}
              <div className="grid min-w-0 gap-3">
                <label className={labelStyle}>
                  {tr("name")}
                  <Input
                    value={current.name}
                    maxLength={128}
                    placeholder={tr("name")}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label className={labelStyle}>
                  {tr("protocol")}
                  <select
                    className={selectStyle}
                    value={current.protocol}
                    onChange={(e) =>
                      patch({
                        protocol: e.target.value,
                        alternateNames: [],
                        models: [],
                        excludedModels: [],
                        workflowText: undefined,
                        apiKey: undefined,
                      })
                    }
                  >
                    {Object.keys(config.protocols).map((key) => (
                      <option key={key} value={key}>
                        {protocols[key] || key}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={labelStyle}>
                  Base URL
                  <Input
                    type="url"
                    placeholder={examples[current.protocol]}
                    autoComplete="off"
                    value={current.baseUrl}
                    onChange={(e) =>
                      patch({
                        baseUrl: e.target.value,
                        models: [],
                        excludedModels: [],
                        alternateNames: [],
                      })
                    }
                  />
                </label>
                <label className={labelStyle}>
                  API Key
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={current.apiKey ?? ""}
                    placeholder={
                      current.hasKey && !changed(current) && current.apiKey === undefined
                        ? tr("retained")
                        : tr("optional")
                    }
                    onChange={(e) => patch({ apiKey: e.target.value || undefined })}
                  />
                </label>
              </div>
              {current.hasKey && (
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={current.apiKey === ""}
                    onChange={(e) => patch({ apiKey: e.target.checked ? "" : undefined })}
                  />
                  {tr("clearKey")}
                </label>
              )}
              {needsKey(current) && <p className="text-xs text-destructive">{tr("keyChanged")}</p>}
              {current.protocol === "mimo_chat_audio" && (
                <label className={labelStyle}>
                  Voice ID
                  <Input
                    value={current.voice ?? ""}
                    maxLength={128}
                    placeholder="mimo_default"
                    onChange={(e) => patch({ voice: e.target.value })}
                  />
                </label>
              )}
              {current.protocol === "comfyui_native" && (
                <label className={labelStyle}>
                  {tr("workflow")}
                  <Textarea
                    value={current.workflowText ?? ""}
                    className="max-h-44 font-mono text-xs"
                    spellCheck={false}
                    placeholder={current.hasWorkflow && !changed(current) ? tr("retained") : "{}"}
                    onChange={(e) => patch({ workflowText: e.target.value })}
                  />
                </label>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => run("test")}>
                  {pending === "test" && (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                  )}
                  {tr("test")}
                </Button>
                {providers.length > 1 || previous(current) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setDeleting(!deleting)}
                  >
                    <Trash2 aria-hidden />
                    {tr("removeService")}
                  </Button>
                ) : null}
              </div>
              {deleting && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  {tr("confirm")}
                  <Button type="button" size="sm" variant="destructive" onClick={drop}>
                    {tr("removeService")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </TabsContent>
        <TabsContent
          value="advanced"
          className="ui-scrollbar min-h-0 min-w-0 overflow-y-auto px-3 py-3 @md:px-5"
        >
          <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{tr("overrideHint")}</p>
          {columns}
          {groups.map((group) => (
            <section key={group.key} className="mt-3 grid min-w-0 gap-2">
              <h4 className="text-xs font-medium text-muted-foreground">
                {t("settings.modelConfig.featureModels.groups." + group.key)}
              </h4>
              {group.features.map((f) =>
                row(
                  f.id + "_MODEL",
                  t("settings.modelConfig.featureModels.features." + f.id),
                  true,
                  f.requiresVision,
                ),
              )}
            </section>
          ))}
          {additional.length > 0 && (
            <section className="mt-3 grid min-w-0 gap-2">
              <h4 className="text-xs font-medium text-muted-foreground">{tr("other")}</h4>
              {additional.map((key) =>
                row(
                  key,
                  t("settings.modelConfig.builtin.features." + key, { defaultValue: key }),
                  true,
                  extraFeatures[key],
                ),
              )}
            </section>
          )}
        </TabsContent>
      </Tabs>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-3 @md:px-5">
        {(error || message) && (
          <p
            role={error ? "alert" : "status"}
            className={
              "mr-auto min-w-0 break-words text-xs " + (error ? "text-destructive" : "text-foreground")
            }
          >
            {error || message}
          </p>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => reset(config)}>
          {tr("reset")}
        </Button>
        <Button
          type="button"
          size="sm"
          className="bg-primary text-primary-foreground hover:bg-primary/90"
          onClick={() => run("save")}
        >
          {pending === "save" && (
            <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
          )}
          {active ? tr("save") : tr("activate")}
        </Button>
      </div>
    </fieldset>
  );
}
