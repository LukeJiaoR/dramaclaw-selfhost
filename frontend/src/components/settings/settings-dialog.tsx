// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertTriangle,
  Camera,
  Check,
  Cpu,
  Eye,
  EyeOff,
  HardDrive,
  Loader2,
  Languages,
  KeyRound,
  Package,
  Plug,
  Plus,
} from "lucide-react";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChannelModelInput } from "@/components/settings/channel-model-input";
import { BuiltinModels } from "@/components/settings/builtin-models";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { safeLocalStorageSet } from "@/lib/localStorageQuota";
import { cn } from "@/lib/utils";
import { mediaStorageErrorMessage } from "@/lib/api-errors";
import { FEATURE_MODEL_GROUPS } from "@/lib/feature-models";
import {
  useModelGatewayConfig,
  useSaveCustomChannelsBatch,
  useSaveEmbeddingModel,
  useSaveMediaModels,
  useSaveProviderChannels,
  useSaveMediaRelayConfig,
  type ModelGatewayConfig,
  type NewApiDatabaseConfigInput,
  type NewApiChannelType,
  type SavedMediaModelConfig,
  type SavedProviderChannelConfig,
} from "@/lib/queries/model-gateway";
import {
  useSettingsStore,
  type AliyunOssStorageConfig,
  type S3StorageConfig,
  type CloudinaryStorageConfig,
  type FeatureModelEntry,
  type FeatureModelSettings,
  type FeatureModelProvider,
  type MediaModelEntry,
  type MediaStorageProvider,
} from "@/stores/settingsStore";
import {
  MEDIA_MODEL_REQUEST_ENDPOINTS,
  defaultMediaModelRequest,
  isMediaModelCatalogType,
  type MediaModelCatalogType,
  type MediaModelType,
} from "@/lib/media-model-catalog-types";
import { isCeRuntime } from "@/lib/runtime-config";
import { AvatarUploadForm } from "@/components/account/avatar-upload-form";
import { PasswordChangeForm } from "@/components/account/password-change-form";
import { normalize, SUPPORTED, type Supported } from "@/i18n/languages";
import { useAppStore } from "@/stores/app-store";
import { FreezoneSkillRecipeSettings } from "./freezone-skill-recipe-settings";
import { AgentKeySettings } from "./agent-key-settings";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPage?: SettingsPage;
  account?: {
    avatarInitial: string;
    displayName: string;
    passwordConfigured: boolean;
    onPasswordChanged?: () => void;
  };
}

export type SettingsPage =
  | "models"
  | "storage"
  | "freezone-skills"
  | "freezone-recipes"
  | "avatar"
  | "password"
  | "language"
  | "agent-keys";
const LANGUAGE_LABEL_KEYS: Record<Supported, string> = {
  zh: "header.account.languageChinese",
  en: "header.account.languageEnglish",
  vi: "header.account.languageVietnamese",
  pt: "header.account.languagePortuguese",
  my: "header.account.languageBurmese",
  ko: "header.account.languageKorean",
};

const MEDIA_STORAGE_PROVIDERS: MediaStorageProvider[] = [
  "aliyun_oss",
  "cloudinary",
  "s3",
];
const COMFY_WORKFLOW_MANAGED_CONFIG_KEY = "_dcManagedByWorkflow";

export function SettingsDialog({ open, onOpenChange, initialPage, account }: SettingsDialogProps) {
  const { t, i18n } = useTranslation();
  const setLanguage = useAppStore((state) => state.setLanguage);
  const activeLanguage = normalize(i18n.resolvedLanguage ?? i18n.language);
  const [accountActionPending, setAccountActionPending] = useState(false);
  const ceRuntime = isCeRuntime();
  const [page, setPage] = useState<SettingsPage>(
    () => initialPage ?? (ceRuntime ? "models" : "freezone-skills"),
  );
  const statusQuery = useModelGatewayConfig(open && ceRuntime);
  const settingsStatus = statusQuery.data?.data;
  const directModels = page === "models" && ceRuntime ? settingsStatus?.builtin : undefined;
  const modelConfigured = settingsStatus?.mode === "builtin" && settingsStatus.effective.configured;
  const mediaStorageConfigured = Boolean(
    settingsStatus?.mediaRelay?.configured,
  );

  useEffect(() => {
    if (open && initialPage) setPage(initialPage);
  }, [initialPage, open]);

  useEffect(() => {
    if (ceRuntime && (page === "avatar" || page === "agent-keys")) {
      setPage("models");
    } else if (!ceRuntime && (page === "models" || page === "storage")) {
      setPage("freezone-skills");
    }
  }, [ceRuntime, page]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!accountActionPending) onOpenChange(nextOpen);
  };
  const navigationPages = [
    ...(account ? [
      ...(!ceRuntime ? [{ page: "avatar" as const, icon: Camera, label: "header.account.changeAvatar" }] : []),
      ...(account.onPasswordChanged ? [{
        page: "password" as const, icon: KeyRound,
        label: account.passwordConfigured ? "header.account.changePassword" : "header.account.setPassword",
      }] : []),
      { page: "language" as const, icon: Languages, label: "header.account.selectLanguage" },
    ] : []),
    ...(ceRuntime ? [
      { page: "models" as const, icon: Cpu, label: "settings.pages.models" },
      { page: "storage" as const, icon: HardDrive, label: "settings.pages.storage" },
    ] : []),
    // CE servers do not provide agent keys, so the page only exists elsewhere.
    ...(!ceRuntime ? [
      { page: "agent-keys" as const, icon: Plug, label: "settings.pages.agentKeys" },
    ] : []),
    { page: "freezone-skills" as const, icon: Package, label: "settings.pages.freezoneSkills" },
  ];

  const pageStatus = (configured: boolean, label: string) => {
    if (statusQuery.isLoading) {
      return (
        <Loader2
          className="absolute top-1 right-1 size-3 animate-spin text-muted-foreground sm:static sm:ml-auto sm:size-3.5"
          aria-hidden
        />
      );
    }
    if (configured) {
      return (
        <span
          className="absolute top-1 right-1 size-2 shrink-0 rounded-full bg-emerald-400 sm:static sm:ml-auto"
          aria-label={t("settings.statusConfigured", { page: label })}
          title={t("settings.statusConfigured", { page: label })}
        />
      );
    }
    return (
      <AlertTriangle
        className="absolute top-1 right-1 size-3.5 shrink-0 text-amber-400 sm:static sm:ml-auto sm:size-4"
        aria-label={t("settings.statusNotConfigured", { page: label })}
      />
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={!accountActionPending}
        className={cn(
          "flex max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-lg border border-border bg-black p-0 ring-0 sm:max-w-[1120px]",
          page === "models" ? "h-[min(92vh,760px)]" : "h-[min(82vh,760px)]",
        )}
      >
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>{t("settings.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label={t("settings.navigationLabel")}
            className="flex w-14 shrink-0 flex-col gap-1 border-r border-border px-2 py-4 sm:w-52 sm:px-3"
          >
            {navigationPages.map(({ page: target, icon: Icon, label }) => (
              <button
                key={target}
                type="button"
                title={t(label)}
                aria-label={t(label)}
                aria-current={page === target || (target === "freezone-skills" && page === "freezone-recipes") ? "page" : undefined}
                disabled={accountActionPending}
                onClick={() => setPage(target)}
                className={cn(
                  "relative flex h-10 items-center justify-center gap-2 rounded-md px-2 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 sm:justify-start sm:px-3",
                  (page === target || (target === "freezone-skills" && page === "freezone-recipes")) ? "bg-white/[0.09] text-foreground" : "text-muted-foreground hover:bg-white/[0.05] hover:text-foreground",
                )}
              >
                <Icon className="size-4" aria-hidden />
                <span className="hidden min-w-0 flex-1 truncate text-left sm:inline">{t(label)}</span>
                {target === "models" ? pageStatus(modelConfigured, t(label)) : target === "storage" ? pageStatus(mediaStorageConfigured, t(label)) : null}
              </button>
            ))}
          </nav>

          {account && ((!ceRuntime && page === "avatar") || page === "password") ? (
            <ScrollArea className="min-w-0 flex-1">
              <div className="mx-auto max-w-[480px] py-3">
                {page === "avatar" ? <AvatarUploadForm
                  avatarInitial={account.avatarInitial}
                  displayName={account.displayName}
                  onOpenChange={onOpenChange}
                  onBusyChange={setAccountActionPending}
                /> : account.onPasswordChanged ? <PasswordChangeForm
                  passwordConfigured={account.passwordConfigured}
                  onOpenChange={onOpenChange}
                  onPasswordChanged={account.onPasswordChanged}
                  onBusyChange={setAccountActionPending}
                /> : null}
              </div>
            </ScrollArea>
          ) : page === "language" ? (
            <section className="min-w-0 flex-1 px-5 py-5">
              <h2 className="font-heading text-sm font-medium">{t("header.account.selectLanguage")}</h2>
              <div className="mt-4 grid max-w-[380px] gap-2" role="group" aria-label={t("header.account.selectLanguage")}>
                {SUPPORTED.map((language) => (
                  <Button
                    key={language}
                    variant="outline"
                    aria-pressed={activeLanguage === language}
                    className="justify-between"
                    onClick={() => {
                      void i18n.changeLanguage(language);
                      setLanguage(language);
                    }}
                  >
                    {t(LANGUAGE_LABEL_KEYS[language])}
                    {activeLanguage === language ? <Check className="size-4" aria-hidden /> : null}
                  </Button>
                ))}
              </div>
            </section>
          ) : directModels ? (
            <BuiltinModels
              config={directModels}
              active={settingsStatus?.mode === "builtin"}
              onSaved={() => statusQuery.refetch()}
            />
          ) : page === "models" ? (
            <div className="flex min-w-0 flex-1 items-center justify-center p-4" role="status">
              {!statusQuery.isLoading ? (
                <Button variant="outline" size="sm" onClick={() => statusQuery.refetch()}>
                  {t("settings.modelConfig.builtin.retry")}
                </Button>
              ) : (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-label={t("settings.modelConfig.builtin.loading")} />
              )}
            </div>
          ) : !ceRuntime && page === "agent-keys" ? (
            <div className="min-w-0 flex-1">
              <ScrollArea className="h-full [&_[data-slot=scroll-area-scrollbar]]:!w-1 [&_[data-slot=scroll-area-scrollbar]]:!border-l-0 [&_[data-slot=scroll-area-scrollbar]]:!p-0">
                <AgentKeySettings open={open} />
              </ScrollArea>
            </div>
          ) : page === "storage" ? (
            <div className="min-w-0 flex-1">
              <ScrollArea className="h-full [&_[data-slot=scroll-area-scrollbar]]:!w-1 [&_[data-slot=scroll-area-scrollbar]]:!border-l-0 [&_[data-slot=scroll-area-scrollbar]]:!p-0">
                <MediaStorageSection />
              </ScrollArea>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <ScrollArea className="h-full [&_[data-slot=scroll-area-scrollbar]]:!w-1 [&_[data-slot=scroll-area-scrollbar]]:!border-l-0 [&_[data-slot=scroll-area-scrollbar]]:!p-0">
                <FreezoneSkillRecipeSettings
                  kind={page === "freezone-skills" ? "skills" : "recipes"}
                  onBackToSkills={() => setPage("freezone-skills")}
                  onOpenRecipes={() => setPage("freezone-recipes")}
                  open={open && (page === "freezone-skills" || page === "freezone-recipes")}
                />
              </ScrollArea>
            </div>
          )}
        </div>

        {!directModels && <div className="flex justify-end border-t border-border px-5 py-3.5">
          <DialogClose render={<Button variant="outline" size="sm" disabled={accountActionPending} />}>
            {t("settings.close")}
          </DialogClose>
        </div>}
      </DialogContent>
    </Dialog>
  );
}

async function getRequestErrorMessage(
  error: unknown,
  fallback: string,
): Promise<string> {
  const requestError = error as {
    data?: unknown;
    response?: Response;
    message?: unknown;
  } | null;
  // Ky 2 consumes the response body and exposes the parsed payload as error.data.
  const data = requestError?.data;
  if (typeof data === "string" && data.trim()) return data.trim();
  const dataMessage = getResponseErrorMessage(data, "");
  if (dataMessage) return dataMessage;

  const response = requestError?.response;
  if (response && !response.bodyUsed) {
    try {
      const text = (await response.clone().text()).trim();
      if (text) {
        try {
          return getResponseErrorMessage(JSON.parse(text), text);
        } catch {
          return text;
        }
      }
    } catch {
      // Cloning can throw synchronously; error reporting must still reach the toast.
    }
  }
  const message = requestError?.message;
  return typeof message === "string" && message.trim()
    ? message.trim()
    : fallback;
}

function getResponseErrorMessage(response: unknown, fallback: string): string {
  if (response && typeof response === "object") {
    const data = response as {
      detail?: unknown;
      error?: unknown;
      message?: unknown;
    };
    for (const value of [data.detail, data.error, data.message]) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    const payload = (data as { data?: unknown }).data;
    if (payload && typeof payload === "object") {
      const result = (payload as { result?: unknown }).result;
      if (result && typeof result === "object") {
        const error = (result as { error?: unknown }).error;
        if (typeof error === "string" && error.trim()) return error.trim();
      }
      const results = (payload as { results?: unknown }).results;
      if (Array.isArray(results)) {
        const failed = results.find(
          (item) =>
            item &&
            typeof item === "object" &&
            typeof (item as { error?: unknown }).error === "string" &&
            Boolean(((item as { error?: string }).error ?? "").trim()),
        ) as { error?: unknown } | undefined;
        if (typeof failed?.error === "string" && failed.error.trim()) {
          return failed.error.trim();
        }
      }
    }
    if (Array.isArray(data.detail)) {
      const first = data.detail.find(
        (item) => item && typeof item === "object",
      ) as { msg?: unknown } | undefined;
      if (typeof first?.msg === "string" && first.msg.trim())
        return first.msg.trim();
    }
  }
  return fallback;
}

const MEDIA_MODEL_ROWS: readonly {
  model: string;
  kind: MediaModelType;
  officialOnly?: boolean;
}[] = [
  { model: "LingShan-G2", kind: "image" },
  { model: "LingShan-NB-2", kind: "image" },
  { model: "seedance-2.0", kind: "video" },
  { model: "seedance-2.0-fast", kind: "video" },
  { model: "seedance-2.0-mini", kind: "video" },
  { model: "happyhorse-1.0", kind: "video" },
  { model: "seed-audio-1.0", kind: "audio" },
  { model: "index-tts-2", kind: "audio" },
  { model: "LingShan-MU-11", kind: "audio" },
];

const MAINLINE_MEDIA_MODEL_IDS = new Set(
  MEDIA_MODEL_ROWS.filter((row) => !row.officialOnly).map((row) => row.model),
);

interface QuickProfileChannel {
  id: string;
  provider: FeatureModelProvider;
  type?: number;
  baseUrl: string;
  priority?: number;
  settings?: Record<string, unknown>;
}

interface QuickProfileModel {
  channel: string;
  model: string;
  mediaType?: MediaModelType;
  label?: string;
  enabled?: boolean;
  sortOrder?: number;
  config?: Record<string, unknown>;
}

interface QuickModelProfile {
  version: 2;
  name: string;
  channels: QuickProfileChannel[];
  featureModels: {
    text: QuickProfileModel;
    vision: QuickProfileModel;
    overrides: Record<string, QuickProfileModel>;
  };
  embedding: QuickProfileModel & { dimension: number; batchSize: number };
  mediaModels: Record<string, QuickProfileModel>;
}

type ChannelCapability =
  | "text"
  | "vision"
  | "embedding"
  | "rerank"
  | "image"
  | "video"
  | "audio";

const CUSTOM_PROVIDER_CHANNEL_TYPES: Readonly<Record<string, number>> = {
  fal_ai: 61,
  comfyui: 63,
};

function customProviderChannelType(provider: string): number | undefined {
  return CUSTOM_PROVIDER_CHANNEL_TYPES[provider];
}

export function providersSupportingCapability(
  configuredProviders: readonly FeatureModelProvider[],
  channelTypeByProvider: ReadonlyMap<string, NewApiChannelType>,
  capability: ChannelCapability,
  currentProvider?: FeatureModelProvider,
): FeatureModelProvider[] {
  const supported = configuredProviders.filter((provider) => {
    const channelType = channelTypeByProvider.get(provider);
    return !channelType || channelType.capabilities.includes(capability);
  });
  if (
    currentProvider &&
    configuredProviders.includes(currentProvider) &&
    !supported.includes(currentProvider)
  ) {
    return [currentProvider, ...supported];
  }
  return supported;
}

const seedanceModes = ["text_to_video", "first_frame", "first_last_frame", "all_reference", "image_to_video", "image_reference"];
const videoProfileConfig = (supportedModes: string[]) => ({ request: defaultMediaModelRequest("video"), supportedModes });

const RECOMMENDED_MEDIA_MODELS: Readonly<Record<string, QuickProfileModel>> = {
  "seed-audio-1.0": {
    channel: "doubao_audio",
    model: "seed-audio-1.0",
    label: "Seed Audio",
    mediaType: "audio",
    config: { request: { endpoint: "audio/speech", parameters: [] }, voiceDesignMode: "prompted_speech" },
  },
  "LingShan-G2": {
    channel: "openrouter",
    model: "openai/gpt-image-2",
    mediaType: "image",
  },
  "LingShan-NB-2": {
    channel: "openrouter",
    model: "google/gemini-3.1-flash-image",
    mediaType: "image",
  },
  "seedance-2.0": {
    channel: "volcengine",
    model: "doubao-seedance-2-0-260128",
    mediaType: "video",
    config: videoProfileConfig(seedanceModes),
  },
  "seedance-2.0-fast": {
    channel: "volcengine",
    model: "doubao-seedance-2-0-fast-260128",
    mediaType: "video",
    config: videoProfileConfig(seedanceModes),
  },
  "seedance-2.0-mini": {
    channel: "volcengine",
    model: "doubao-seedance-2-0-mini-260615",
    mediaType: "video",
    config: videoProfileConfig([...seedanceModes, "video_edit"]),
  },
  "happyhorse-1.0": {
    channel: "openrouter",
    model: "alibaba/happyhorse-1.0",
    mediaType: "video",
    config: videoProfileConfig(["text_to_video", "first_frame", "image_to_video", "image_reference", "video_edit"]),
  },
  "index-tts-2": {
    channel: "openrouter",
    model: "openai/gpt-audio",
    mediaType: "audio",
    config: {}, // Keep the existing quick profile; the gateway defaults to speech.
  },
  "LingShan-MU-11": {
    channel: "openrouter",
    model: "openai/gpt-audio",
    mediaType: "audio",
    config: {},
  },
};

const RECOMMENDED_LOCAL_NEWAPI_PROFILE: QuickModelProfile = {
  version: 2,
  name: "OpenRouter + VolcEngine + Doubao Audio",
  channels: [
    { id: "doubao_audio", provider: "doubao_audio", type: 62, baseUrl: "", priority: 0, settings: {} },
    {
      id: "openrouter",
      provider: "openrouter",
      baseUrl: "",
      priority: 0,
      settings: {},
    },
    {
      id: "volcengine",
      provider: "volcengine",
      baseUrl: "",
      priority: 0,
      settings: {},
    },
  ],
  featureModels: {
    text: { channel: "openrouter", model: "openai/gpt-6-luna" },
    vision: { channel: "openrouter", model: "openai/gpt-6-luna" },
    overrides: {},
  },
  embedding: {
    channel: "openrouter",
    model: "qwen/qwen3-embedding-8b",
    dimension: 1024,
    batchSize: 10,
  },
  mediaModels: Object.fromEntries(
    Object.entries(RECOMMENDED_MEDIA_MODELS).map(([model, mapping]) => [
      model,
      {
        ...mapping,
        label: mapping.label ?? model,
        enabled: true,
        sortOrder: 100,
        config:
          mapping.config ??
          (isMediaModelCatalogType(mapping.mediaType)
            ? { request: defaultMediaModelRequest(mapping.mediaType) }
            : {}),
      },
    ]),
  ),
};

type QuickProfileKind = "recommended" | "custom";

interface StoredQuickProfiles {
  version: 1;
  selected: QuickProfileKind;
  customProfileJson: string;
  appliedProfileJson: string;
}

const QUICK_PROFILES_STORAGE_KEY = "dramaclaw-ce-quick-model-profiles";
const RECOMMENDED_PROFILE_JSON = JSON.stringify(
  RECOMMENDED_LOCAL_NEWAPI_PROFILE,
  null,
  2,
);

function loadStoredQuickProfiles(): StoredQuickProfiles {
  const fallback: StoredQuickProfiles = {
    version: 1,
    selected: "recommended",
    customProfileJson: "",
    appliedProfileJson: "",
  };
  if (typeof window === "undefined") return fallback;
  try {
    const stored = JSON.parse(
      localStorage.getItem(QUICK_PROFILES_STORAGE_KEY) ?? "null",
    ) as Partial<StoredQuickProfiles> | null;
    if (!stored || stored.version !== 1) return fallback;
    // Older versions persisted JSON.stringify(null) when reconciliation failed.
    const applied = typeof stored.appliedProfileJson === "string" &&
      stored.appliedProfileJson.trim() !== "null" ? stored.appliedProfileJson : "";
    const draft = typeof stored.customProfileJson === "string" ? stored.customProfileJson : "";
    return {
      version: 1,
      selected: stored.selected === "custom" ? "custom" : "recommended",
      customProfileJson: draft.trim() === "null" ? applied : draft,
      appliedProfileJson: applied,
    };
  } catch {
    return fallback;
  }
}

function saveStoredQuickProfiles(
  value: Omit<StoredQuickProfiles, "version">,
): void {
  safeLocalStorageSet(
    QUICK_PROFILES_STORAGE_KEY,
    JSON.stringify({ version: 1, ...value } satisfies StoredQuickProfiles),
  );
}

function parseQuickModelProfile(value: string): QuickModelProfile {
  const profile = JSON.parse(value) as QuickModelProfile;
  if (profile.version !== 2) throw new Error("unsupported profile version");
  if (!Array.isArray(profile.channels) || profile.channels.length === 0) {
    throw new Error("channels must be a non-empty array");
  }
  const channelIds = new Set<string>();
  const providers = new Set<string>();
  for (const channel of profile.channels) {
    const id = channel.id?.trim();
    if (!id) throw new Error("channel.id is required");
    if (channelIds.has(id)) throw new Error(`duplicate channel id: ${id}`);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(channel.provider)) {
      throw new Error(`unsupported provider: ${channel.provider}`);
    }
    if (
      channel.type !== undefined &&
      (!Number.isInteger(channel.type) || channel.type <= 0)
    ) {
      throw new Error(`invalid channel type: ${channel.provider}`);
    }
    if (channel.provider === "comfyui") {
      const workflows = readComfyUIWorkflows(channel.settings ?? {});
      const model = readComfyUIModelName(channel.settings ?? {});
      if (!channel.baseUrl?.trim())
        throw new Error("ComfyUI channel.baseUrl is required");
      if (!model) throw new Error("ComfyUI model name is required");
      if (Object.keys(workflows).length === 0)
        throw new Error("ComfyUI requires at least one workflow");
    }
    if (providers.has(channel.provider)) {
      throw new Error(
        `duplicate provider is not supported yet: ${channel.provider}`,
      );
    }
    channelIds.add(id);
    providers.add(channel.provider);
  }
  const validateModel = (item: QuickProfileModel | undefined, path: string) => {
    if (!item?.channel?.trim() || !channelIds.has(item.channel.trim())) {
      throw new Error(
        `${path}.channel does not reference a configured channel`,
      );
    }
    if (!item.model?.trim()) throw new Error(`${path}.model is required`);
  };
  validateModel(profile.featureModels?.text, "featureModels.text");
  validateModel(profile.featureModels?.vision, "featureModels.vision");
  for (const [featureId, item] of Object.entries(
    profile.featureModels?.overrides ?? {},
  )) {
    validateModel(item, `featureModels.overrides.${featureId}`);
  }
  validateModel(profile.embedding, "embedding");
  if (
    !Number.isInteger(profile.embedding.dimension) ||
    profile.embedding.dimension <= 0
  ) {
    throw new Error("embedding.dimension must be a positive integer");
  }
  if (
    !Number.isInteger(profile.embedding.batchSize) ||
    profile.embedding.batchSize <= 0
  ) {
    throw new Error("embedding.batchSize must be a positive integer");
  }
  if (!profile.mediaModels || typeof profile.mediaModels !== "object") {
    throw new Error("mediaModels must be an object");
  }
  for (const [model, item] of Object.entries(profile.mediaModels)) {
    validateModel(item, `mediaModels.${model}`);
  }
  return profile;
}

export function syncQuickProfileFromAdvancedSettings(
  profile: QuickModelProfile,
  settings: FeatureModelSettings,
): QuickModelProfile | null {
  const usableProviderChannels = Object.values(settings.providerChannels).filter((channel) => {
    if (channel.provider !== "comfyui") return true;
    if (!channel.baseUrl.trim()) return false;
    const comfySettings = normalizeProviderChannelSettings("comfyui", channel.settings);
    return (
      Boolean(readComfyUIModelName(comfySettings)) &&
      Object.keys(readComfyUIWorkflows(comfySettings)).length > 0
    );
  });
  if (usableProviderChannels.length === 0) return null;

  const previousChannelByProvider = new Map(
    profile.channels.map((channel) => [channel.provider, channel]),
  );
  const usedChannelIds = new Set<string>();
  const channels = usableProviderChannels.map((channel) => {
    const previous = previousChannelByProvider.get(channel.provider);
    let id = previous?.id || channel.provider;
    for (let suffix = 2; usedChannelIds.has(id); suffix += 1) id = `${channel.provider}-${suffix}`;
    usedChannelIds.add(id);
    return {
      id,
      provider: channel.provider,
      ...(previous?.type
        ? { type: previous.type }
        : customProviderChannelType(channel.provider)
          ? { type: customProviderChannelType(channel.provider) }
          : {}),
      baseUrl: channel.baseUrl,
      priority: channel.priority,
      settings: normalizeProviderChannelSettings(channel.provider, channel.settings),
    };
  });
  const channelIdByProvider = new Map(channels.map((channel) => [channel.provider, channel.id]));
  const activeChannelIds = new Set(channels.map((channel) => channel.id));
  const modelFromEntry = (entry: FeatureModelEntry | undefined): QuickProfileModel | null => {
    const channel = entry && channelIdByProvider.get(entry.provider);
    const model = entry?.model.trim() ?? "";
    return channel && model ? { channel, model } : null;
  };
  const firstFeatureModel = (requiresVision: boolean) => {
    for (const group of FEATURE_MODEL_GROUPS) {
      for (const feature of group.features) {
        if (Boolean(feature.requiresVision) !== requiresVision) continue;
        const selected = modelFromEntry(settings.featureModels[feature.id]);
        if (selected) return selected;
      }
    }
    return null;
  };
  const keepActiveModel = (item: QuickProfileModel) =>
    activeChannelIds.has(item.channel) && item.model.trim() ? item : null;
  const text = keepActiveModel(profile.featureModels.text) ?? firstFeatureModel(false);
  const vision = keepActiveModel(profile.featureModels.vision) ?? firstFeatureModel(true);
  if (!text || !vision) return null;

  const overrides: Record<string, QuickProfileModel> = {};
  for (const group of FEATURE_MODEL_GROUPS) {
    for (const feature of group.features) {
      const selected = modelFromEntry(settings.featureModels[feature.id]);
      if (!selected) continue;
      const fallback = feature.requiresVision ? vision : text;
      if (
        selected.channel !== fallback.channel ||
        selected.model !== fallback.model
      ) {
        overrides[feature.id] = selected;
      }
    }
  }

  const configuredEmbedding = settings.embeddingModel;
  const embeddingChannel = configuredEmbedding
    ? channelIdByProvider.get(configuredEmbedding.provider)
    : undefined;
  const embedding = embeddingChannel && configuredEmbedding?.upstreamModel.trim()
    ? {
        channel: embeddingChannel,
        model: configuredEmbedding.upstreamModel.trim(),
        dimension: configuredEmbedding.dimension,
        batchSize: configuredEmbedding.batchSize ?? profile.embedding.batchSize,
      }
    : null;
  if (!embedding) return null;

  const mediaModels = Object.fromEntries(
    Object.entries(settings.mediaModels).flatMap(([model, entry]) => {
      const channel = channelIdByProvider.get(entry.provider);
      if (!channel) return [];
      return [[
            model,
            {
              channel,
              model: entry.upstreamModel || model,
              ...(entry.mediaType ? { mediaType: entry.mediaType } : {}),
              ...(entry.label ? { label: entry.label } : {}),
              enabled: entry.enabled !== false,
              sortOrder: entry.sortOrder ?? 100,
              config: entry.config ?? {},
            },
          ] as const];
    }),
  );

  const next: QuickModelProfile = {
    ...profile,
    channels,
    featureModels: { text, vision, overrides },
    embedding,
    mediaModels,
  };
  try {
    return parseQuickModelProfile(JSON.stringify(next));
  } catch {
    return null;
  }
}

export function QuickLocalNewApiSetup({
  config,
  loading,
  newApiBaseUrl,
  database,
}: {
  config: ModelGatewayConfig | undefined;
  loading: boolean;
  newApiBaseUrl: string;
  database: NewApiDatabaseConfigInput | undefined;
}) {
  const { t } = useTranslation();
  const saveProviderChannels = useSaveProviderChannels();
  const saveBatch = useSaveCustomChannelsBatch();
  const saveEmbedding = useSaveEmbeddingModel();
  const saveMedia = useSaveMediaModels();
  const addProviderChannel = useSettingsStore(
    (s) => s.addFeatureProviderChannel,
  );
  const updateProviderChannel = useSettingsStore(
    (s) => s.updateFeatureProviderChannel,
  );
  const updateFeatureModel = useSettingsStore((s) => s.updateFeatureModel);
  const setEmbeddingModel = useSettingsStore((s) => s.setEmbeddingModel);
  const setMediaModels = useSettingsStore((s) => s.setMediaModels);
  const localSettings = useSettingsStore((s) => s.featureModelConfig);
  // These three sections are persisted on the server. The advanced panels can
  // display them without copying them back to the browser's settings store.
  const saved = config?.provisioner;
  const advancedSettings = useMemo<FeatureModelSettings>(() => saved ? {
    ...localSettings,
    providerChannels: saved.providerChannels ? Object.fromEntries(
      saved.providerChannels.map(({ provider, baseUrl, priority, settings }) => [
        provider, { provider, baseUrl, priority: priority ?? 0, settings: settings ?? {}, upstreamKey: "" },
      ]),
    ) : localSettings.providerChannels,
    embeddingModel: saved.embeddingModel,
    mediaModels: saved.mediaModels ?? localSettings.mediaModels,
  } : localSettings, [saved, localSettings]);
  const [upstreamKeys, setUpstreamKeys] = useState<Record<string, string>>({});
  const [recentlySavedChannels, setRecentlySavedChannels] = useState<
    SavedProviderChannelConfig[]
  >([]);
  const [storedProfiles] = useState(loadStoredQuickProfiles);
  const [selectedProfileKind, setSelectedProfileKind] =
    useState<QuickProfileKind>(
      storedProfiles.selected,
    );
  const [customProfileJson, setCustomProfileJson] = useState(
    storedProfiles.customProfileJson,
  );
  const [appliedProfileJson, setAppliedProfileJson] = useState(
    storedProfiles.appliedProfileJson,
  );
  const [applyError, setApplyError] = useState("");
  const [applyingStep, setApplyingStep] = useState("");
  const profileJson =
    selectedProfileKind === "recommended"
      ? RECOMMENDED_PROFILE_JSON
      : customProfileJson;
  const appliedProfileKind: QuickProfileKind | null = appliedProfileJson
    ? appliedProfileJson === RECOMMENDED_PROFILE_JSON
      ? "recommended"
      : "custom"
    : null;
  const parsedProfile = useMemo(() => {
    try {
      return parseQuickModelProfile(profileJson);
    } catch {
      return null;
    }
  }, [profileJson]);
  const advancedSettingsKey = JSON.stringify(advancedSettings);
  const previousAdvancedSettingsKey = useRef<string | null>("");
  useEffect(() => {
    if (loading || !config || applyingStep) return;
    if (previousAdvancedSettingsKey.current === advancedSettingsKey) return;
    const justApplied = previousAdvancedSettingsKey.current === null;
    previousAdvancedSettingsKey.current = advancedSettingsKey;
    if (justApplied) return;
    let base = RECOMMENDED_LOCAL_NEWAPI_PROFILE;
    try {
      if (appliedProfileJson) base = parseQuickModelProfile(appliedProfileJson);
    } catch {
      return;
    }
    const synced = syncQuickProfileFromAdvancedSettings(base, advancedSettings);
    if (!synced) return;
    const syncedJson = JSON.stringify(synced, null, 2);
    if (syncedJson === appliedProfileJson) return;
    const draft = customProfileJson && customProfileJson !== appliedProfileJson
      ? customProfileJson : syncedJson;
    const selected = appliedProfileJson ? selectedProfileKind : "custom";
    setSelectedProfileKind(selected);
    setCustomProfileJson(draft);
    setAppliedProfileJson(syncedJson);
    saveStoredQuickProfiles({
      selected,
      customProfileJson: draft,
      appliedProfileJson: syncedJson,
    });
  }, [
    loading,
    config,
    applyingStep,
    customProfileJson,
    advancedSettings,
    advancedSettingsKey,
    appliedProfileJson,
    selectedProfileKind,
  ]);
  const localNewApiReady = Boolean(
    config?.custom?.configured && config?.provisioner?.database?.available,
  );
  const isPending = [
    saveProviderChannels,
    saveBatch,
    saveEmbedding,
    saveMedia,
  ].some((mutation) => mutation.isPending);

  const handleApply = async () => {
    setApplyError("");
    if (!localNewApiReady) {
      setApplyError(t("settings.modelConfig.quick.initializeFirst"));
      return;
    }
    let profile: QuickModelProfile;
    try {
      profile = parseQuickModelProfile(profileJson);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setApplyError(t("settings.modelConfig.quick.invalidJson", { message }));
      return;
    }

    const usedChannelIds = new Set<string>([
      profile.featureModels.text.channel,
      profile.featureModels.vision.channel,
      profile.embedding.channel,
      ...Object.values(profile.featureModels.overrides).map(
        (item) => item.channel,
      ),
      ...Object.values(profile.mediaModels).map((item) => item.channel),
    ]);
    const activeChannels = profile.channels.filter((channel) =>
      usedChannelIds.has(channel.id),
    );
    const savedProviderByName = new Map(
      [
        ...(config?.provisioner?.providerChannels ?? []),
        ...recentlySavedChannels,
      ].map((channel) => [channel.provider, channel]),
    );
    const channelsToSave = profile.channels.filter(
      (channel) =>
        usedChannelIds.has(channel.id) ||
        Boolean(upstreamKeys[channel.id]?.trim()) ||
        Boolean(savedProviderByName.get(channel.provider)?.configured),
    );
    const missingKeyChannels = activeChannels.filter(
      (channel) =>
        channel.provider !== "comfyui" &&
        !upstreamKeys[channel.id]?.trim() &&
        !savedProviderByName.get(channel.provider)?.configured,
    );
    if (missingKeyChannels.length > 0) {
      setApplyError(
        t("settings.modelConfig.quick.missingKeys", {
          channels: missingKeyChannels.map((channel) => channel.id).join("、"),
        }),
      );
      return;
    }
    const channelById = new Map(
      profile.channels.map((channel) => [channel.id, channel]),
    );
    const featureMappingsByChannel = new Map<string, Record<string, string>>();
    const selectedFeatureModels = new Map<string, QuickProfileModel>();
    for (const group of FEATURE_MODEL_GROUPS) {
      for (const feature of group.features) {
        const selected =
          profile.featureModels.overrides[feature.id] ??
          (feature.requiresVision
            ? profile.featureModels.vision
            : profile.featureModels.text);
        selectedFeatureModels.set(feature.id, selected);
        const mapping = featureMappingsByChannel.get(selected.channel) ?? {};
        mapping[feature.defaultModel] = selected.model.trim();
        featureMappingsByChannel.set(selected.channel, mapping);
      }
    }
    // Quick profiles configure the custom NewAPI stack, while ComfyUI mappings
    // are shared with Hybrid mode. Applying a profile that does not mention
    // ComfyUI must not erase those independently managed local overrides.
    const mediaModels: Record<string, SavedMediaModelConfig> =
      Object.fromEntries(
        Object.entries(config?.provisioner?.mediaModels ?? {}).filter(
          ([, item]) => item.provider === "comfyui",
        ),
      );
    for (const [rawModel, item] of Object.entries(profile.mediaModels)) {
      const model = rawModel.trim();
      const upstreamModel = item.model.trim();
      const channel = channelById.get(item.channel)!;
      if (model && upstreamModel)
        mediaModels[model] = {
          provider: channel.provider,
          upstreamModel,
          ...(item.mediaType ? { mediaType: item.mediaType } : {}),
          ...(item.label ? { label: item.label } : {}),
          enabled: item.enabled !== false,
          sortOrder: item.sortOrder ?? 100,
          config: item.config ?? {},
        };
    }

    const fail = (step: string, response: unknown): never => {
      throw new Error(
        `${step}: ${getResponseErrorMessage(response, t("settings.modelConfig.requestFailed"))}`,
      );
    };
    try {
      setApplyingStep(t("settings.modelConfig.quick.steps.channel"));
      const channelResult = await saveProviderChannels.mutateAsync({
        preserveUnmentioned: true,
        channels: channelsToSave.map((channel) => ({
          provider: channel.provider,
          ...(channel.type ? { type: channel.type } : {}),
          ...(channel.provider !== "comfyui" && upstreamKeys[channel.id]?.trim()
            ? { upstreamKey: upstreamKeys[channel.id].trim() }
            : {}),
          baseUrl: channel.baseUrl.trim(),
          priority: channel.priority ?? 0,
          settings: normalizeProviderChannelSettings(
            channel.provider,
            channel.settings ?? {},
          ),
        })),
      });
      if (channelResult.ok !== true || !("data" in channelResult)) {
        fail(t("settings.modelConfig.quick.steps.channel"), channelResult);
      }
      const savedChannels =
        "data" in channelResult ? channelResult.data.channels : [];
      setRecentlySavedChannels(savedChannels);

      setApplyingStep(t("settings.modelConfig.quick.steps.features"));
      const featureResult = await saveBatch.mutateAsync({
        newApiBaseUrl: newApiBaseUrl.trim(),
        ...(database ? { database } : {}),
        channels: [...featureMappingsByChannel.entries()].map(
          ([channelId, modelMapping]) => {
            const channel = channelById.get(channelId)!;
            return {
              provider: channel.provider,
              ...(channel.type ? { type: channel.type } : {}),
              upstreamKey: upstreamKeys[channel.id]?.trim() ?? "",
              modelMapping,
              group: "default",
              priority: channel.priority ?? 0,
              weight: 0,
              baseUrl: channel.baseUrl.trim(),
              testModel: "",
              settings: normalizeProviderChannelSettings(
                channel.provider,
                channel.settings ?? {},
              ),
            };
          },
        ),
      });
      if (!featureResult.ok || featureResult.data.failed) {
        fail(t("settings.modelConfig.quick.steps.features"), featureResult);
      }

      setApplyingStep(t("settings.modelConfig.quick.steps.embedding"));
      const embeddingChannel = channelById.get(profile.embedding.channel)!;
      const embeddingResult = await saveEmbedding.mutateAsync({
        newApiBaseUrl: newApiBaseUrl.trim(),
        ...(database ? { database } : {}),
        provider: embeddingChannel.provider,
        upstreamModel: profile.embedding.model.trim(),
        dimension: profile.embedding.dimension,
        batchSize: profile.embedding.batchSize,
      });
      if (!embeddingResult.ok)
        fail(t("settings.modelConfig.quick.steps.embedding"), embeddingResult);

      if (Object.keys(mediaModels).length) {
        setApplyingStep(t("settings.modelConfig.quick.steps.media"));
        const mediaResult = await saveMedia.mutateAsync({
          newApiBaseUrl: newApiBaseUrl.trim(),
          ...(database ? { database } : {}),
          models: mediaModels,
        });
        if (!mediaResult.ok || mediaResult.data.failed) {
          fail(t("settings.modelConfig.quick.steps.media"), mediaResult);
        }
      }

      for (const channel of profile.channels) {
        addProviderChannel(channel.provider);
        updateProviderChannel(channel.provider, {
          upstreamKey: "",
          baseUrl: channel.baseUrl,
          priority: channel.priority ?? 0,
          settings: normalizeProviderChannelSettings(
            channel.provider,
            channel.settings ?? {},
          ),
        });
      }
      for (const group of FEATURE_MODEL_GROUPS) {
        for (const feature of group.features) {
          const selected = selectedFeatureModels.get(feature.id)!;
          const channel = channelById.get(selected.channel)!;
          updateFeatureModel(feature.id, {
            provider: channel.provider,
            model: selected.model,
          });
        }
      }
      setEmbeddingModel({
        provider: embeddingChannel.provider,
        upstreamModel: profile.embedding.model,
        dimension: profile.embedding.dimension,
        batchSize: profile.embedding.batchSize,
      });
      setMediaModels(mediaModels);
      // The first rendered snapshot after a successful apply is already synced.
      previousAdvancedSettingsKey.current = null;
      const nextCustomProfileJson =
        selectedProfileKind === "custom" ? profileJson : customProfileJson;
      setAppliedProfileJson(profileJson);
      saveStoredQuickProfiles({
        selected: selectedProfileKind,
        customProfileJson: nextCustomProfileJson,
        appliedProfileJson: profileJson,
      });
      setUpstreamKeys({});
      toast.success(t("settings.modelConfig.quick.applied"));
    } catch (error) {
      const message = await getRequestErrorMessage(
        error,
        t("settings.modelConfig.requestFailed"),
      );
      setApplyError(message);
      toast.error(message);
    } finally {
      setApplyingStep("");
    }
  };

  return (
    <div className="mt-5 rounded-md border border-border/70 p-3">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h4 className="text-xs font-medium text-foreground">
            {t("settings.modelConfig.quick.title")}
          </h4>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {t("settings.modelConfig.quick.description")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-md border border-border/70 p-1">
          <Button
            type="button"
            size="sm"
            variant={
              selectedProfileKind === "recommended" ? "secondary" : "ghost"
            }
            className="h-6 px-2 text-[10px]"
            onClick={() => {
              setSelectedProfileKind("recommended");
              saveStoredQuickProfiles({
                selected: "recommended",
                customProfileJson,
                appliedProfileJson,
              });
            }}
          >
            {t("settings.modelConfig.quick.recommended")}
            {appliedProfileKind === "recommended"
              ? ` · ${t("settings.modelConfig.quick.active")}`
              : ""}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={selectedProfileKind === "custom" ? "secondary" : "ghost"}
            className="h-6 px-2 text-[10px]"
            onClick={() => {
              const nextCustom = customProfileJson || RECOMMENDED_PROFILE_JSON;
              setCustomProfileJson(nextCustom);
              setSelectedProfileKind("custom");
              saveStoredQuickProfiles({
                selected: "custom",
                customProfileJson: nextCustom,
                appliedProfileJson,
              });
            }}
          >
            {t("settings.modelConfig.quick.custom")}
            {appliedProfileKind === "custom"
              ? ` · ${t("settings.modelConfig.quick.active")}`
              : ""}
          </Button>
        </div>
      </div>

      <div className="mt-3 rounded-md border border-border/60 p-3">
        <p className="text-[11px] font-medium text-foreground">
          {t("settings.modelConfig.quick.channelKeysTitle")}
        </p>
        {parsedProfile ? (
          <div className="mt-3 space-y-3">
            {parsedProfile.channels
              .filter((channel) => channel.provider !== "comfyui")
              .map((channel) => {
                const saved = [
                  ...recentlySavedChannels,
                  ...(config?.provisioner?.providerChannels ?? []),
                ].find(
                  (item) =>
                    item.provider === channel.provider && item.configured,
                );
                return (
                  <div
                    key={channel.id}
                    className="grid grid-cols-[150px_minmax(0,1fr)] items-end gap-3"
                  >
                    <div className="pb-2 text-[11px] text-muted-foreground">
                      <p className="font-medium text-foreground">
                        {channel.id}
                      </p>
                      <p>{channel.provider}</p>
                    </div>
                    <FieldRow
                      secret
                      name={`quick-upstream-key-${channel.id}`}
                      autoComplete="off"
                      label={t("settings.modelConfig.quick.upstreamKey")}
                      value={upstreamKeys[channel.id] ?? ""}
                      onChange={(value) =>
                        setUpstreamKeys((current) => ({
                          ...current,
                          [channel.id]: value,
                        }))
                      }
                      placeholder={
                        saved
                          ? t(
                              "settings.modelConfig.quick.savedKeyPlaceholder",
                              {
                                preview: saved.upstreamKeyPreview,
                              },
                            )
                          : t(
                              "settings.modelConfig.quick.upstreamKeyPlaceholder",
                            )
                      }
                    />
                  </div>
                );
              })}
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-amber-300">
            {t("settings.modelConfig.quick.fixJsonFirst")}
          </p>
        )}
        <p className="mt-2 text-[11px] text-muted-foreground">
          {t("settings.modelConfig.quick.keyHint")}
        </p>
      </div>

      <details className="mt-3 rounded-md border border-border/60 bg-white/[0.02]">
        <summary className="cursor-pointer px-3 py-2.5 text-[11px] font-medium text-foreground">
          {t("settings.modelConfig.quick.editJson")}
        </summary>
        <div className="border-t border-border/60 p-3">
          <Textarea
            value={profileJson}
            readOnly={selectedProfileKind === "recommended"}
            onChange={(event) => {
              const value = event.target.value;
              setCustomProfileJson(value);
              saveStoredQuickProfiles({
                selected: "custom",
                customProfileJson: value,
                appliedProfileJson,
              });
            }}
            spellCheck={false}
            className="min-h-72 resize-y font-mono text-[11px] leading-relaxed"
          />
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            {selectedProfileKind === "recommended"
              ? t("settings.modelConfig.quick.recommendedJsonHint")
              : t("settings.modelConfig.quick.jsonHint")}
          </p>
        </div>
      </details>
      {applyError ? (
        <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] leading-relaxed text-destructive">
          {applyError}
        </p>
      ) : null}
      <div className="mt-3 flex items-center justify-between gap-3">
        <p className="text-[11px] text-muted-foreground">
          {applyingStep
            ? t("settings.modelConfig.quick.applying", { step: applyingStep })
            : !localNewApiReady
              ? t("settings.modelConfig.quick.initializeFirst")
              : t("settings.modelConfig.quick.applyHint")}
        </p>
        <Button
          type="button"
          size="sm"
          onClick={handleApply}
          disabled={loading || isPending || !localNewApiReady}
        >
          {isPending ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t("settings.modelConfig.quick.apply")}
        </Button>
      </div>
    </div>
  );
}

const FEATURE_PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  midjourney: "Midjourney",
  azure: "Azure",
  ollama: "Ollama",
  midjourneyplus: "MidjourneyPlus",
  openaimax: "OpenAIMax",
  ohmygpt: "OhMyGPT",
  custom: "Custom",
  ails: "AILS",
  aiproxy: "AIProxy",
  palm: "PaLM",
  api2gpt: "API2GPT",
  aigc2d: "AIGC2D",
  anthropic: "Anthropic",
  baidu: "Baidu",
  zhipu: "Zhipu",
  ali: "Ali",
  xunfei: "Xunfei",
  "360": "360",
  openrouter: "OpenRouter",
  aiproxylibrary: "AIProxyLibrary",
  fastgpt: "FastGPT",
  tencent: "Tencent",
  gemini: "Gemini",
  moonshot: "Moonshot",
  zhipuv4: "ZhipuV4",
  perplexity: "Perplexity",
  lingyiwanwu: "LingYiWanWu",
  aws: "AWS",
  cohere: "Cohere",
  minimax: "MiniMax",
  sunoapi: "SunoAPI",
  dify: "Dify",
  jina: "Jina",
  cloudflare: "Cloudflare",
  siliconflow: "SiliconFlow",
  vertexai: "VertexAI",
  mistral: "Mistral",
  deepseek: "DeepSeek",
  mokaai: "MokaAI",
  volcengine: "VolcEngine",
  baiduv2: "BaiduV2",
  xinference: "Xinference",
  xai: "xAI",
  coze: "Coze",
  kling: "Kling",
  jimeng: "Jimeng",
  vidu: "Vidu",
  submodel: "Submodel",
  doubaovideo: "DoubaoVideo",
  sora: "Sora",
  replicate: "Replicate",
  codex: "Codex",
};

function featureProviderLabel(
  provider: string,
  channelTypes?: ReadonlyMap<string, NewApiChannelType>,
): string {
  return (
    channelTypes?.get(provider)?.name ||
    FEATURE_PROVIDER_LABELS[provider] ||
    provider
  );
}

function audioRequestEndpoint(config?: Record<string, unknown>) {
  const request = config?.request;
  return request && typeof request === "object" && "endpoint" in request
    ? request.endpoint : "audio/speech";
}

function validSpeechTarget(id: string, item: MediaModelEntry | undefined, enabled: boolean) {
  return !!item?.provider && (!enabled || item.enabled !== false) &&
    (item.mediaType ?? MEDIA_MODEL_ROWS.find((row) => row.model === id)?.kind) === "audio" &&
    audioRequestEndpoint(item.config) === "audio/speech";
}

export function LocalMediaModelEditor({
  newApiBaseUrl,
  database,
  originalModel,
  entry,
  models,
  configuredProviders,
  comfyOnly,
  onCancel,
  onSave,
}: {
  newApiBaseUrl: string;
  database: NewApiDatabaseConfigInput | undefined;
  originalModel: string | null;
  entry?: MediaModelEntry;
  models: Record<string, MediaModelEntry>;
  configuredProviders: readonly FeatureModelProvider[];
  comfyOnly: boolean;
  onCancel: () => void;
  onSave: (model: string, entry: MediaModelEntry) => void;
}) {
  const { t } = useTranslation();
  const initialType: MediaModelCatalogType = isMediaModelCatalogType(
    entry?.mediaType,
  )
    ? entry.mediaType
    : MEDIA_MODEL_ROWS.find((row) => row.model === originalModel)?.kind ?? "video";
  const fixedModel = !!originalModel && MAINLINE_MEDIA_MODEL_IDS.has(originalModel);
  const [model, setModel] = useState(originalModel ?? "");
  const [label, setLabel] = useState(entry?.label ?? originalModel ?? "");
  const [mediaType, setMediaType] = useState<MediaModelCatalogType>(initialType);
  const [provider, setProvider] = useState<FeatureModelProvider>(
    entry?.provider ?? configuredProviders[0] ?? (comfyOnly ? "comfyui" : ""),
  );
  const [upstreamModel, setUpstreamModel] = useState(
    entry?.upstreamModel ?? originalModel ?? "",
  );
  const [enabled, setEnabled] = useState(entry?.enabled !== false);
  const [sortOrder, setSortOrder] = useState(entry?.sortOrder ?? 100);
  const defaultConfig = { request: defaultMediaModelRequest(mediaType) };
  const [configJson, setConfigJson] = useState(
    JSON.stringify(entry?.config ?? defaultConfig, null, 2),
  );
  const parsedConfig = useMemo(() => {
    try {
      const parsed = JSON.parse(configJson) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }, [configJson]);
  const setCapability = (key: string, value: unknown) => {
    if (!parsedConfig) {
      toast.error(
        t("settings.modelConfig.mediaModels.invalidCapabilitiesJson"),
      );
      return;
    }
    const next = { ...parsedConfig };
    if (value === undefined || value === null || value === "") delete next[key];
    else next[key] = value;
    setConfigJson(JSON.stringify(next, null, 2));
  };
  const stringOptions = (key: string): string[] =>
    Array.isArray(parsedConfig?.[key])
      ? (parsedConfig[key] as unknown[]).map(String)
      : [];
  const endpoint = audioRequestEndpoint(parsedConfig ?? undefined);
  const audioPurpose = parsedConfig?.voiceDesignMode === "prompted_speech" && endpoint === "audio/speech"
    ? "prompted_speech" : typeof endpoint === "string" ? endpoint : "";
  const speechTargets = Object.entries(models).filter(([id, item]) =>
    id !== model.trim() && id !== originalModel && validSpeechTarget(id, item, enabled),
  );
  const changeAudioPurpose = (purpose: string | null) => {
    if (!purpose || !parsedConfig) return;
    const next = { ...parsedConfig };
    delete next.targetModel;
    delete next.voiceDesignMode;
    if (purpose === "prompted_speech") next.voiceDesignMode = purpose;
    next.request = { endpoint: purpose === "prompted_speech" ? "audio/speech" : purpose, parameters: [] };
    setConfigJson(JSON.stringify(next, null, 2));
  };

  const handleMediaTypeChange = (nextType: MediaModelCatalogType) => {
    if (nextType === mediaType) return;
    setMediaType(nextType);
    if (nextType === "audio" || mediaType === "audio") {
      setConfigJson(JSON.stringify({ request: defaultMediaModelRequest(nextType) }, null, 2));
      return;
    }
    try {
      const current = JSON.parse(configJson) as Record<string, unknown>;
      const request =
        current.request &&
        typeof current.request === "object" &&
        !Array.isArray(current.request)
          ? (current.request as Record<string, unknown>)
          : {};
      setConfigJson(
        JSON.stringify(
          {
            ...current,
            request: {
              ...request,
              endpoint: MEDIA_MODEL_REQUEST_ENDPOINTS[nextType],
              parameters: Array.isArray(request.parameters)
                ? request.parameters
                : [],
            },
          },
          null,
          2,
        ),
      );
    } catch {
      // Keep invalid draft text so the user can repair it before saving.
    }
  };

  const handleSave = () => {
    const cleanModel = model.trim();
    if (!cleanModel || !label.trim() || !provider) {
      toast.error(t("settings.modelConfig.mediaModels.missingModelFields"));
      return;
    }
    let config: Record<string, unknown>;
    try {
      const parsed = JSON.parse(configJson) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error();
      config = parsed as Record<string, unknown>;
      delete config[COMFY_WORKFLOW_MANAGED_CONFIG_KEY];
    } catch {
      toast.error(
        t("settings.modelConfig.mediaModels.invalidCapabilitiesJson"),
      );
      return;
    }
    if (mediaType === "audio" && endpoint === "audio/voice-designs" &&
        !speechTargets.some(([id]) => id === config.targetModel)) {
      toast.error(t("settings.modelConfig.mediaModels.audioTargetRequired"));
      return;
    }
    onSave(cleanModel, {
      provider,
      upstreamModel: upstreamModel.trim() || cleanModel,
      mediaType,
      label: label.trim(),
      enabled,
      sortOrder,
      config,
    });
  };

  return (
    <div className="p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-foreground">
            {t(
              originalModel
                ? "settings.modelConfig.mediaModels.editModelTitle"
                : "settings.modelConfig.mediaModels.addModelTitle",
            )}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t("settings.modelConfig.mediaModels.capabilitiesHint")}
          </p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <FieldRow
          label={t("settings.modelConfig.mediaModels.modelId")}
          value={model}
          readOnly={fixedModel}
          onChange={setModel}
          placeholder={mediaType === "audio" ? "seed-audio-1.0" : "seedance-2.0-mini"}
        />
        <FieldRow
          label={t("settings.modelConfig.mediaModels.displayName")}
          value={label}
          onChange={setLabel}
          placeholder={mediaType === "audio" ? "Seed Audio" : "Seedance 2.0 Mini"}
        />
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <Label className="justify-start text-[11px] font-normal text-muted-foreground">
            {t("settings.modelConfig.mediaModels.mediaType")}
          </Label>
          <Select
            value={mediaType}
            disabled={comfyOnly || fixedModel}
            onValueChange={(value) =>
              handleMediaTypeChange(value as MediaModelCatalogType)
            }
          >
            <SelectTrigger size="sm" aria-label={t("settings.modelConfig.mediaModels.mediaType")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectItem value="image">
                {t("settings.modelConfig.mediaModels.types.image")}
              </SelectItem>
              <SelectItem value="video">
                {t("settings.modelConfig.mediaModels.types.video")}
              </SelectItem>
              {!comfyOnly && <SelectItem value="audio">
                {t("settings.modelConfig.mediaModels.types.audio")}
              </SelectItem>}
              <SelectItem value="blockout">
                {t("settings.modelConfig.mediaModels.types.blockout")}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <Label className="justify-start text-[11px] font-normal text-muted-foreground">
            {t("settings.modelConfig.mediaModels.colProvider")}
          </Label>
          <Select
            value={provider}
            onValueChange={(value) =>
              setProvider(value as FeatureModelProvider)
            }
            disabled={comfyOnly}
          >
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {configuredProviders.map((item) => (
                <SelectItem key={item} value={item}>
                  {featureProviderLabel(item)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="col-span-2">
          <div className="grid grid-cols-[120px_1fr] items-center gap-3">
            <Label className="justify-start text-[11px] font-normal text-muted-foreground">
              {t("settings.modelConfig.mediaModels.colUpstreamModel")}
            </Label>
            <ChannelModelInput
              provider={provider}
              newApiBaseUrl={newApiBaseUrl}
              database={database}
              value={upstreamModel}
              onChange={setUpstreamModel}
              placeholder={model || "upstream-model-name"}
              className="h-9"
            />
          </div>
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <Label className="justify-start text-[11px] font-normal text-muted-foreground">
            {t("settings.modelConfig.mediaModels.sortOrder")}
          </Label>
          <Input
            type="number"
            value={sortOrder}
            onChange={(event) => setSortOrder(Number(event.target.value) || 0)}
            className="h-8"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          {t("settings.modelConfig.mediaModels.enabled")}
        </label>
      </div>
      {mediaType === "audio" && (
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <Label>{t("settings.modelConfig.mediaModels.audioPurpose")}</Label>
            <Select value={audioPurpose} onValueChange={changeAudioPurpose} disabled={!parsedConfig}>
              <SelectTrigger aria-label={t("settings.modelConfig.mediaModels.audioPurpose")}>
                <SelectValue>{t(`settings.modelConfig.mediaModels.${
                  audioPurpose === "prompted_speech" ? "promptedSpeech" :
                  audioPurpose === "audio/voice-designs" ? "voiceDesign" : "speech"
                }`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="audio/speech">{t("settings.modelConfig.mediaModels.speech")}</SelectItem>
                <SelectItem value="prompted_speech">{t("settings.modelConfig.mediaModels.promptedSpeech")}</SelectItem>
                <SelectItem value="audio/voice-designs">{t("settings.modelConfig.mediaModels.voiceDesign")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {audioPurpose === "audio/voice-designs" && <div>
            <Label>{t("settings.modelConfig.mediaModels.audioTarget")}</Label>
            <Select value={String(parsedConfig?.targetModel ?? "")} onValueChange={(id) => setCapability("targetModel", id)}>
              <SelectTrigger aria-label={t("settings.modelConfig.mediaModels.audioTarget")}><SelectValue /></SelectTrigger>
              <SelectContent>{speechTargets.map(([id, item]) => (
                <SelectItem key={id} value={id}>{item.label || id}</SelectItem>
              ))}</SelectContent>
            </Select>
            {!speechTargets.length && <p className="mt-1 text-xs text-muted-foreground">{t("settings.modelConfig.mediaModels.audioTargetRequired")}</p>}
          </div>}
        </div>
      )}
      {(mediaType === "image" || mediaType === "video") && (
        <div className="mt-3">
          <p className="text-[11px] font-medium text-foreground">
            {t("settings.modelConfig.mediaModels.commonCapabilities")}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <CatalogMultiSelectField
              label={t("settings.modelConfig.mediaModels.resolutionOptions")}
              value={stringOptions("resolutionOptions")}
              onChange={(value) => setCapability("resolutionOptions", value)}
              options={
                mediaType === "image"
                  ? ["1K", "2K", "3K", "4K", "8K", "1024x1024", "2048x2048"]
                  : ["480p", "720p", "1080p", "2K", "4K"]
              }
            />
            <CatalogMultiSelectField
              label={t("settings.modelConfig.mediaModels.ratioOptions")}
              value={stringOptions("ratioOptions")}
              onChange={(value) => setCapability("ratioOptions", value)}
              options={[
                "1:1",
                "16:9",
                "9:16",
                "4:3",
                "3:4",
                "3:2",
                "2:3",
                "21:9",
                "adaptive",
              ]}
            />
            {mediaType === "image" ? (
              <CatalogListField
                label={t("settings.modelConfig.mediaModels.qualityOptions")}
                value={stringOptions("qualityOptions")}
                onChange={(value) => setCapability("qualityOptions", value)}
                placeholder="low, medium, high"
              />
            ) : (
              <>
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.minDuration")}
                  value={parsedConfig?.minDuration}
                  onChange={(value) => setCapability("minDuration", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.maxDuration")}
                  value={parsedConfig?.maxDuration}
                  onChange={(value) => setCapability("maxDuration", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.referenceImageMax")}
                  value={parsedConfig?.referenceImageMax}
                  min={0}
                  onChange={(value) => setCapability("referenceImageMax", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.referenceVideoMax")}
                  value={parsedConfig?.referenceVideoMax}
                  min={0}
                  onChange={(value) => setCapability("referenceVideoMax", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.referenceAudioMax")}
                  value={parsedConfig?.referenceAudioMax}
                  min={0}
                  onChange={(value) => setCapability("referenceAudioMax", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.referenceFileMax")}
                  value={parsedConfig?.referenceFileMax}
                  min={0}
                  max={1}
                  onChange={(value) => setCapability("referenceFileMax", value)}
                />
                <CatalogNumberField
                  label={t("settings.modelConfig.mediaModels.referenceLinkMax")}
                  value={parsedConfig?.referenceLinkMax}
                  min={0}
                  max={1}
                  onChange={(value) => setCapability("referenceLinkMax", value)}
                />
                <CatalogListField
                  label={t("settings.modelConfig.mediaModels.referenceFileTypes")}
                  value={stringOptions("referenceFileTypes")}
                  onChange={(value) => setCapability("referenceFileTypes", value)}
                  placeholder="pdf, docx, xlsx, pptx, txt, md"
                />
                {[
                  "referenceAudioMinSeconds",
                  "referenceAudioMaxSeconds",
                  "referenceAudioTotalMinSeconds",
                  "referenceAudioTotalMaxSeconds",
                  "referenceVideoMinSeconds",
                  "referenceVideoMaxSeconds",
                  "referenceVideoTotalMinSeconds",
                  "referenceVideoTotalMaxSeconds",
                ].map((field) => (
                  <CatalogNumberField
                    key={field}
                    label={t(`settings.modelConfig.mediaModels.${field}`)}
                    value={parsedConfig?.[field]}
                    min={0.1}
                    step={0.1}
                    onChange={(value) => setCapability(field, value)}
                  />
                ))}
                <label className="flex items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={parsedConfig?.humanReview === true}
                    onChange={(event) =>
                      setCapability("humanReview", event.target.checked)
                    }
                  />
                  {t("settings.modelConfig.mediaModels.humanReview")}
                </label>
                <div className="col-span-2">
                  <p className="mb-2 text-[11px] text-muted-foreground">
                    {t("settings.modelConfig.mediaModels.supportedModes")}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {/* 左边是后端目录里的模式值，右边只是展示名，和视频节点的页签共用词条。 */}
                    {[
                      ["text_to_video", "node.videoNode.tabs.textToVideo"],
                      ["first_frame", "node.videoNode.tabs.firstFrame"],
                      ["first_last_frame", "node.videoNode.tabs.firstLastFrame"],
                      ["image_to_video", "node.videoNode.tabs.imageToVideo"],
                      ["image_reference", "node.videoNode.tabs.imageReference"],
                      ["all_reference", "node.videoNode.tabs.allReference"],
                      ["video_edit", "node.videoNode.tabs.videoEdit"],
                      ["video_extend", "node.videoNode.tabs.videoExtend"],
                    ].map(([value, labelKey]) => {
                      const selected = stringOptions("supportedModes");
                      return (
                        <label
                          key={value}
                          className="flex items-center gap-2 text-xs text-foreground"
                        >
                          <input
                            type="checkbox"
                            checked={selected.includes(value)}
                            onChange={(event) =>
                              setCapability(
                                "supportedModes",
                                event.target.checked
                                  ? [...selected, value]
                                  : selected.filter((item) => item !== value),
                              )
                            }
                          />
                          {t(labelKey)}
                        </label>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      <div className="mt-3 border-t border-border/60 pt-3">
        <Label className="text-[11px] font-normal text-muted-foreground">
          {t("settings.modelConfig.mediaModels.capabilitiesJson")}
        </Label>
        <Textarea
          value={configJson}
          onChange={(event) => setConfigJson(event.target.value)}
          spellCheck={false}
          className="mt-1 h-56 resize-y font-mono text-[11px]"
        />
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="button" size="sm" onClick={handleSave}>
          {t("settings.modelConfig.mediaModels.applyModelEdit")}
        </Button>
      </div>
    </div>
  );
}

function CatalogListField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
}) {
  const normalized = value.join(", ");
  const [draft, setDraft] = useState(normalized);
  useEffect(() => setDraft(normalized), [normalized]);
  return (
    <div>
      <Label className="text-[11px] font-normal text-muted-foreground">
        {label}
      </Label>
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          onChange([
            ...new Set(
              draft
                .split(/[,，]/)
                .map((item) => item.trim())
                .filter(Boolean),
            ),
          ])
        }
        placeholder={placeholder}
        className="mt-1 h-8"
      />
    </div>
  );
}

function CatalogMultiSelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string[];
  options: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const { t } = useTranslation();
  const [customValue, setCustomValue] = useState("");
  const choices = [
    ...options,
    ...value.filter((item) => !options.includes(item)),
  ];
  const toggle = (option: string, selected: boolean) => {
    onChange(
      selected
        ? [...new Set([...value, option])]
        : value.filter((item) => item !== option),
    );
  };
  const addCustomValues = () => {
    const additions = customValue
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (additions.length === 0) return;
    onChange([...new Set([...value, ...additions])]);
    setCustomValue("");
  };

  return (
    <div>
      <Label className="text-[11px] font-normal text-muted-foreground">
        {label}
      </Label>
      <div className="mt-1 rounded-md border border-input/80 bg-background/30 p-2">
        <div className="flex flex-wrap gap-x-3 gap-y-2">
          {choices.map((option) => (
            <label
              key={option}
              className="flex items-center gap-1.5 text-xs text-foreground"
            >
              <input
                type="checkbox"
                checked={value.includes(option)}
                onChange={(event) => toggle(option, event.target.checked)}
              />
              <span>{option}</span>
            </label>
          ))}
        </div>
        <div className="mt-2 flex gap-2 border-t border-border/60 pt-2">
          <Input
            value={customValue}
            onChange={(event) => setCustomValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addCustomValues();
              }
            }}
            placeholder={t(
              "settings.modelConfig.mediaModels.customOptionPlaceholder",
            )}
            className="h-7"
          />
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            title={t("settings.modelConfig.mediaModels.addCustomOption")}
            onClick={addCustomValues}
            disabled={!customValue.trim()}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function CatalogNumberField({
  label,
  value,
  min = 1,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: unknown;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number | undefined) => void;
}) {
  return (
    <div>
      <Label className="text-[11px] font-normal text-muted-foreground">
        {label}
      </Label>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={typeof value === "number" ? value : ""}
        onChange={(event) =>
          onChange(event.target.value ? Number(event.target.value) : undefined)
        }
        className="mt-1 h-8"
      />
    </div>
  );
}

function readComfyUIWorkflows(
  settings: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const comfyui = settings.comfyui;
  if (!comfyui || typeof comfyui !== "object" || Array.isArray(comfyui))
    return {};
  const config = comfyui as Record<string, unknown>;
  const routes = config.workflow_routes;
  if (Array.isArray(routes)) {
    return Object.fromEntries(
      routes.flatMap((route) => {
        if (!route || typeof route !== "object" || Array.isArray(route))
          return [];
        const item = route as Record<string, unknown>;
        const id = typeof item.id === "string" ? item.id.trim() : "";
        const workflow = item.workflow;
        if (
          !id ||
          !workflow ||
          typeof workflow !== "object" ||
          Array.isArray(workflow)
        )
          return [];
        return [[id, workflow as Record<string, unknown>]];
      }),
    );
  }
  const workflows = config.workflow_by_model;
  if (!workflows || typeof workflows !== "object" || Array.isArray(workflows))
    return {};
  return Object.fromEntries(
    Object.entries(workflows).filter(
      (entry): entry is [string, Record<string, unknown>] =>
        Boolean(entry[0]) &&
        Boolean(entry[1]) &&
        typeof entry[1] === "object" &&
        !Array.isArray(entry[1]),
    ),
  );
}

function readComfyUIModelName(settings: Record<string, unknown>): string {
  const comfyui = settings.comfyui;
  if (!comfyui || typeof comfyui !== "object" || Array.isArray(comfyui))
    return "";
  const config = comfyui as Record<string, unknown>;
  if (typeof config.model_name === "string" && config.model_name.trim()) {
    return config.model_name.trim();
  }
  if (Array.isArray(config.workflow_routes)) {
    for (const route of config.workflow_routes) {
      if (!route || typeof route !== "object" || Array.isArray(route)) continue;
      const match = (route as Record<string, unknown>).match;
      if (!match || typeof match !== "object" || Array.isArray(match)) continue;
      const models = (match as Record<string, unknown>).models;
      if (Array.isArray(models) && typeof models[0] === "string") {
        const model = models[0].trim();
        if (model) return model;
      }
    }
  }
  const legacyModels = Object.keys(readComfyUIWorkflows(settings));
  if (legacyModels.length === 1) return legacyModels[0];
  if (
    legacyModels.length > 1 &&
    legacyModels.every((model) => /^minimax[_-]h3(?:[_-]|$)/i.test(model))
  ) {
    return "MiniMax-H3-local";
  }
  return legacyModels[0] ?? "";
}

function buildComfyUIWorkflowRoutes(
  workflows: Record<string, Record<string, unknown>>,
): Record<string, unknown>[] {
  return Object.entries(workflows).map(([id, workflow]) => ({
    id,
    match: {},
    workflow,
  }));
}

function normalizeProviderChannelSettings(
  provider: string,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  if (provider !== "comfyui") return settings;
  const comfyui =
    settings.comfyui &&
    typeof settings.comfyui === "object" &&
    !Array.isArray(settings.comfyui)
      ? (settings.comfyui as Record<string, unknown>)
      : {};
  if (Array.isArray(comfyui.workflow_routes)) return settings;
  const workflows = readComfyUIWorkflows(settings);
  const workflowIds = Object.keys(workflows);
  const isLegacyH3Group =
    workflowIds.length > 1 &&
    workflowIds.every((id) => /^minimax[_-]h3(?:[_-]|$)/i.test(id));
  if (workflowIds.length !== 1 && !isLegacyH3Group) return settings;
  const model = readComfyUIModelName(settings);
  if (!model) return settings;
  const normalized = { ...comfyui };
  delete normalized.workflow_by_model;
  delete normalized.workflow;
  normalized.model_name = model;
  normalized.workflow_routes = buildComfyUIWorkflowRoutes(workflows);
  return { ...settings, comfyui: normalized };
}

function MediaStorageSection() {
  const { t } = useTranslation();
  const configQuery = useModelGatewayConfig(true);
  const mediaRelay = configQuery.data?.data.mediaRelay;
  const mediaStorage = useSettingsStore((s) => s.mediaStorage);
  const setProvider = useSettingsStore((s) => s.setMediaStorageProvider);
  const updateCloudinary = useSettingsStore(
    (s) => s.updateCloudinaryStorageConfig,
  );
  const updateAliyunOss = useSettingsStore(
    (s) => s.updateAliyunOssStorageConfig,
  );
  const saveMediaRelay = useSaveMediaRelayConfig();
  const updateS3 = useSettingsStore((s) => s.updateS3StorageConfig);

  const { provider, cloudinary, aliyunOss, s3 } = mediaStorage;
  const [ttlSeconds, setTtlSeconds] = useState("1800");
  const mediaRelayKey = JSON.stringify(mediaRelay ?? {});
  useEffect(() => {
    if (!mediaRelay) return;
    if (
      mediaRelay.provider === "aliyun_oss" ||
      mediaRelay.provider === "cloudinary" ||
      mediaRelay.provider === "s3"
    ) {
      setProvider(mediaRelay.provider as MediaStorageProvider);
    }
    if (mediaRelay.endpoint || mediaRelay.bucket) {
      updateAliyunOss({
        endpoint: mediaRelay.endpoint || aliyunOss.endpoint,
        bucket: mediaRelay.bucket || aliyunOss.bucket,
        ...(mediaRelay.configured
          ? { accessKeyId: "", accessKeySecret: "" }
          : {}),
      });
    }
    if (mediaRelay.cloudName || mediaRelay.apiFolder) {
      updateCloudinary({
        cloudName: mediaRelay.cloudName || cloudinary.cloudName,
        apiFolder: mediaRelay.apiFolder || cloudinary.apiFolder,
        ...(mediaRelay.provider === "cloudinary" && mediaRelay.configured
          ? { apiKey: "", apiSecret: "" }
          : {}),
      });
    }
    if (mediaRelay.s3Endpoint || mediaRelay.s3Bucket) {
      updateS3({
        endpoint: mediaRelay.s3Endpoint ?? "",
        bucket: mediaRelay.s3Bucket ?? "",
        region: mediaRelay.s3Region ?? "us-east-1",
        pathStyle: mediaRelay.s3PathStyle ?? false,
        ...(mediaRelay.provider === "s3" && mediaRelay.configured
          ? { accessKeyId: "", accessKeySecret: "" }
          : {}),
      });
    }
    if (mediaRelay.ttlSeconds) {
      setTtlSeconds((current) =>
        current === String(mediaRelay.ttlSeconds)
          ? current
          : String(mediaRelay.ttlSeconds),
      );
    }
    // Full AccessKey values must never be kept after the backend has a saved config.
    // Users re-enter them only when creating/updating the OSS relay credentials.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaRelayKey]);

  const hasConfiguredMediaRelay = Boolean(mediaRelay?.configured);
  const configuredProvider = hasConfiguredMediaRelay
    ? mediaRelay?.provider
    : provider;
  const localizeStorageError = (message: string) =>
    mediaStorageErrorMessage(message, t) ?? message;
  const providerLabel = (value: string | undefined) =>
    value === "s3" ? t("settings.mediaStorage.providerS3")
      : value === "cloudinary" ? t("settings.mediaStorage.providerCloudinary")
        : t("settings.mediaStorage.providerAliyunOss");
  const handleSave = async () => {
    const ttl = Number(ttlSeconds.trim() || "0");
    if (!Number.isFinite(ttl) || ttl <= 0) {
      toast.error(t("settings.mediaStorage.validation.ttlSeconds"));
      return;
    }
    if (provider === "s3" && ttl > 604800) {
      toast.error(t("settings.mediaStorage.validation.s3TtlSeconds"));
      return;
    }
    try {
      const res = await saveMediaRelay.mutateAsync(
        provider === "cloudinary"
          ? {
              provider: "cloudinary",
              ttlSeconds: Math.trunc(ttl),
              cloudName: cloudinary.cloudName.trim(),
              apiFolder: cloudinary.apiFolder.trim(),
              ...(cloudinary.apiKey.trim()
                ? { apiKey: cloudinary.apiKey.trim() }
                : {}),
              ...(cloudinary.apiSecret.trim()
                ? { apiSecret: cloudinary.apiSecret.trim() }
                : {}),
            }
          : provider === "s3" ? {
              provider: "s3",
              ttlSeconds: Math.trunc(ttl),
              s3Endpoint: s3.endpoint.trim(),
              s3Bucket: s3.bucket.trim(),
              s3Region: s3.region.trim(),
              s3PathStyle: s3.pathStyle,
              ...(s3.accessKeyId.trim() ? { s3AccessKeyId: s3.accessKeyId.trim() } : {}),
              ...(s3.accessKeySecret.trim() ? { s3AccessKeySecret: s3.accessKeySecret.trim() } : {}),
            } : {
              provider: "aliyun_oss",
              ttlSeconds: Math.trunc(ttl),
              endpoint: aliyunOss.endpoint.trim(),
              bucket: aliyunOss.bucket.trim(),
              ...(aliyunOss.accessKeyId.trim()
                ? { accessKeyId: aliyunOss.accessKeyId.trim() }
                : {}),
              ...(aliyunOss.accessKeySecret.trim()
                ? { accessKeySecret: aliyunOss.accessKeySecret.trim() }
                : {}),
            },
      );
      if (!res.ok) {
        toast.error(localizeStorageError(res.error));
        return;
      }
      if (provider === "cloudinary") {
        updateCloudinary({ apiKey: "", apiSecret: "" });
      } else if (provider === "s3") {
        updateS3({ accessKeyId: "", accessKeySecret: "" });
      } else {
        updateAliyunOss({ accessKeyId: "", accessKeySecret: "" });
      }
      toast.success(
        provider === "cloudinary"
          ? t("settings.mediaStorage.cloudinarySaveSuccess")
          : provider === "s3" ? t("settings.mediaStorage.s3SaveSuccess")
          : t("settings.mediaStorage.saveSuccess"),
      );
    } catch (error) {
      toast.error(
        localizeStorageError(
          await getRequestErrorMessage(
            error,
            t("settings.mediaStorage.saveFailed"),
          ),
        ),
      );
    }
  };

  return (
    <section className="px-5 py-5">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-1.5 rounded-full",
            hasConfiguredMediaRelay ? "bg-emerald-400" : "bg-amber-400",
          )}
        />
        <h3 className="font-heading text-sm font-medium text-foreground">
          {t("settings.mediaStorage.title")}
        </h3>
        {!hasConfiguredMediaRelay ? (
          <AlertTriangle
            className="size-3.5 text-amber-400"
            aria-label={t("settings.mediaStorage.warningIconLabel")}
          />
        ) : null}
        <span className="ml-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("settings.mediaStorage.currentPlan")}:{" "}
          {providerLabel(configuredProvider)}
        </span>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        {t("settings.mediaStorage.description")}
      </p>

      <p className="mt-3 text-xs text-muted-foreground">
        {t("settings.mediaStorage.status")}:{" "}
        <span
          className={
            hasConfiguredMediaRelay ? "text-emerald-400" : "text-amber-300"
          }
        >
          {hasConfiguredMediaRelay
            ? t("settings.mediaStorage.configured")
            : t("settings.mediaStorage.notConfigured")}
        </span>
        {hasConfiguredMediaRelay && mediaRelay?.source ? (
          <span className="ml-2 text-[11px] text-muted-foreground/80">
            {t("settings.mediaStorage.source", { source: mediaRelay.source })}
          </span>
        ) : null}
      </p>
      {!hasConfiguredMediaRelay ? (
        <div className="mt-3 flex gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
          <AlertTriangle
            className="mt-0.5 size-3.5 shrink-0 text-amber-300"
            aria-hidden
          />
          <p>{t("settings.mediaStorage.notConfiguredImpact")}</p>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <span className="w-[64px] shrink-0 text-xs text-muted-foreground">
          {t("settings.mediaStorage.provider")}
        </span>
        <Tabs
          value={provider}
          className="min-w-0 max-w-full"
          onValueChange={(value) => setProvider(value as MediaStorageProvider)}
        >
          <TabsList className="flex-wrap group-data-horizontal/tabs:h-auto">
            {MEDIA_STORAGE_PROVIDERS.map((p) => (
              <TabsTrigger key={p} value={p} className="h-7">
                {providerLabel(p)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="mt-4 space-y-2.5">
        {provider === "cloudinary" ? (
          <CloudinaryFields
            config={cloudinary}
            onChange={updateCloudinary}
            apiKeyPreview={mediaRelay?.cloudinaryApiKeyPreview ?? ""}
            apiSecretPreview={mediaRelay?.cloudinaryApiSecretPreview ?? ""}
          />
        ) : provider === "s3" ? (
          <S3Fields
            config={s3}
            onChange={updateS3}
            ttlSeconds={ttlSeconds}
            onTtlSecondsChange={setTtlSeconds}
            accessKeyIdPreview={mediaRelay?.s3AccessKeyIdPreview ?? ""}
            accessKeySecretPreview={mediaRelay?.s3AccessKeySecretPreview ?? ""}
          />
        ) : (
          <ObjectStorageFields
            config={aliyunOss}
            onChange={updateAliyunOss}
            ttlSeconds={ttlSeconds}
            onTtlSecondsChange={setTtlSeconds}
            accessKeyIdPreview={mediaRelay?.accessKeyIdPreview ?? ""}
            accessKeySecretPreview={mediaRelay?.accessKeySecretPreview ?? ""}
          />
        )}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {provider === "cloudinary" ? (
              <>
                {t("settings.mediaStorage.cloudinaryFieldsHint")}{" "}
                <a
                  href="https://cloudinary.com/users/register/free"
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-400 hover:text-cyan-300"
                >
                  {t("settings.mediaStorage.cloudinaryRegisterLink")}
                </a>
              </>
            ) : provider === "s3" ? (
              t("settings.mediaStorage.s3FieldsHint")
            ) : (
              t("settings.mediaStorage.fieldsHint")
            )}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          className="shrink-0"
          onClick={handleSave}
          disabled={saveMediaRelay.isPending || configQuery.isLoading}
        >
          {saveMediaRelay.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : null}
          {provider === "cloudinary"
            ? t("settings.mediaStorage.saveCloudinary")
            : provider === "s3" ? t("settings.mediaStorage.saveS3")
            : t("settings.mediaStorage.save")}
        </Button>
      </div>
    </section>
  );
}

function CloudinaryFields({
  config,
  onChange,
  apiKeyPreview,
  apiSecretPreview,
}: {
  config: CloudinaryStorageConfig;
  onChange: (patch: Partial<CloudinaryStorageConfig>) => void;
  apiKeyPreview: string;
  apiSecretPreview: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <FieldRow
        label={t("settings.mediaStorage.fields.cloudName")}
        value={config.cloudName}
        onChange={(v) => onChange({ cloudName: v })}
      />
      <FieldRow
        secret
        name="cloudinary-api-key"
        label={t("settings.mediaStorage.fields.apiKey")}
        value={config.apiKey}
        onChange={(v) => onChange({ apiKey: v })}
        placeholder={apiKeyPreview || undefined}
        savedPreview={apiKeyPreview}
      />
      <FieldRow
        secret
        name="cloudinary-api-secret"
        label={t("settings.mediaStorage.fields.apiSecret")}
        value={config.apiSecret}
        onChange={(v) => onChange({ apiSecret: v })}
        placeholder={apiSecretPreview || undefined}
        savedPreview={apiSecretPreview}
      />
      <FieldRow
        label={t("settings.mediaStorage.fields.apiFolder")}
        value={config.apiFolder}
        onChange={(v) => onChange({ apiFolder: v })}
      />
    </>
  );
}

function ObjectStorageFields({
  config,
  onChange,
  ttlSeconds,
  onTtlSecondsChange,
  accessKeyIdPreview,
  accessKeySecretPreview,
  namePrefix = "aliyun-oss",
}: {
  config: Pick<AliyunOssStorageConfig, "accessKeyId" | "accessKeySecret" | "bucket" | "endpoint">;
  onChange: (patch: Partial<Pick<AliyunOssStorageConfig, "accessKeyId" | "accessKeySecret" | "bucket" | "endpoint">>) => void;
  ttlSeconds: string;
  onTtlSecondsChange: (value: string) => void;
  accessKeyIdPreview: string;
  accessKeySecretPreview: string;
  namePrefix?: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <FieldRow
        name={`${namePrefix}-access-key-id`}
        label={t("settings.mediaStorage.fields.accessKeyId")}
        value={config.accessKeyId}
        onChange={(v) => onChange({ accessKeyId: v })}
        placeholder={accessKeyIdPreview || undefined}
        savedPreview={accessKeyIdPreview}
      />
      <FieldRow
        secret
        name={`${namePrefix}-access-key-secret`}
        label={t("settings.mediaStorage.fields.accessKeySecret")}
        value={config.accessKeySecret}
        onChange={(v) => onChange({ accessKeySecret: v })}
        placeholder={accessKeySecretPreview || undefined}
        savedPreview={accessKeySecretPreview}
      />
      <FieldRow
        name={`${namePrefix}-bucket`}
        label={t("settings.mediaStorage.fields.bucket")}
        value={config.bucket}
        onChange={(v) => onChange({ bucket: v })}
      />
      <FieldRow
        name={`${namePrefix}-endpoint`}
        label={t("settings.mediaStorage.fields.endpoint")}
        value={config.endpoint}
        onChange={(v) => onChange({ endpoint: v })}
      />
      <FieldRow
        label={t("settings.mediaStorage.fields.ttlSeconds")}
        value={ttlSeconds}
        onChange={onTtlSecondsChange}
      />
    </>
  );
}

function S3Fields(props: {
  config: S3StorageConfig;
  onChange: (patch: Partial<S3StorageConfig>) => void;
  ttlSeconds: string;
  onTtlSecondsChange: (value: string) => void;
  accessKeyIdPreview: string;
  accessKeySecretPreview: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <ObjectStorageFields {...props} namePrefix="s3" />
      <FieldRow
        name="s3-region"
        label={t("settings.mediaStorage.fields.region")}
        value={props.config.region}
        onChange={(region) => props.onChange({ region })}
      />
      <label className="flex items-center gap-3 text-xs text-muted-foreground">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={props.config.pathStyle}
          onChange={(event) => props.onChange({ pathStyle: event.target.checked })}
        />
        {t("settings.mediaStorage.fields.pathStyle")}
      </label>
    </>
  );
}

function FieldRow({
  label,
  value,
  onChange,
  secret = false,
  placeholder,
  name,
  autoComplete,
  savedPreview,
  readOnly,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  secret?: boolean;
  placeholder?: string;
  name?: string;
  autoComplete?: string;
  savedPreview?: string;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!value) setRevealed(false);
  }, [value]);
  const hasSavedSecret = Boolean(savedPreview && !value);
  return (
    <div className="grid grid-cols-[120px_1fr] items-center gap-3">
      <Label htmlFor={inputId} className="justify-start text-[11px] font-normal tracking-wide text-muted-foreground uppercase">
        {label}
      </Label>
      <div className="relative">
        <Input
          id={inputId}
          readOnly={readOnly}
          name={name}
          autoComplete={autoComplete ?? (secret ? "new-password" : undefined)}
          type={secret && !revealed ? "password" : "text"}
          value={value}
          placeholder={
            hasSavedSecret
              ? t("settings.secretSavedPlaceholder", { preview: savedPreview })
              : placeholder
          }
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            "h-9 rounded-md border-input/80 focus-visible:border-ring/70 focus-visible:ring-1 focus-visible:ring-ring/30",
            secret && value && "pr-9",
            hasSavedSecret && "pr-16",
          )}
        />
        {secret && value ? (
          <button
            type="button"
            onClick={() => setRevealed((r) => !r)}
            aria-label={
              revealed
                ? t("settings.mediaStorage.hideSecret")
                : t("settings.mediaStorage.showSecret")
            }
            className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
          >
            {revealed ? (
              <EyeOff className="size-4" />
            ) : (
              <Eye className="size-4" />
            )}
          </button>
        ) : hasSavedSecret ? (
          <span className="absolute top-1/2 right-2 -translate-y-1/2 rounded bg-emerald-400/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
            {t("settings.secretSavedBadge")}
          </span>
        ) : null}
      </div>
    </div>
  );
}
