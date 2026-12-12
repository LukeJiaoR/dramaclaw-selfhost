"""One CE settings snapshot for providers, capability defaults and feature overrides."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)

from novelvideo.shared.runtime_env import uses_local_ce_runtime

MODE_BUILTIN = "builtin"
SETTINGS_KEY = "builtin_model_providers"
Capability = Literal[
    "agent",
    "text",
    "vision",
    "image",
    "storyboard_image",
    "video",
    "tts",
    "music",
    "embedding",
]
PROTOCOLS = {
    "openai": (
        "agent",
        "text",
        "vision",
        "image",
        "storyboard_image",
        "video",
        "tts",
        "music",
        "embedding",
    ),
    "mimo_chat_audio": ("tts",),
    "volcengine_omni": ("video",),
    "veo3": ("video",),
    "comfyui_native": ("video",),
    "autodl_comfyui_h3": ("video",),
}

# Some historical callers use "text.generate" even when sending references.
VISION_FEATURES = {
    "FREEZONE_VISION_MODEL",
    "STYLE_ANALYZER_MODEL",
    "GLOBAL_VIDEO_OPTIMIZER_MODEL",
    "GLOBAL_VIDEO_IDENTITY_DETECTOR_MODEL",
    "SKETCH_GATE_MODEL",
    "PREVIZ_BLOCKOUT_MODEL",
    "SCENE_OVERLAP_ANALYSIS_MODEL",
    "SCENE_SPATIAL_CONTRACT_MODEL",
}


class SettingsModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, populate_by_name=True
    )


class Provider(SettingsModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    name: str = Field(min_length=1, max_length=128)
    # Former channel names are for display/search only. Routing always uses id.
    alternate_names: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list, alias="alternateNames", max_length=32
    )
    base_url: str = Field(alias="baseUrl", max_length=2048)
    protocol: str = "openai"
    voice: str = Field(default="", max_length=128)
    api_key: SecretStr | None = Field(default=None, alias="apiKey", repr=False)
    models: list[str] = Field(default_factory=list, max_length=4096)
    # A removal affects the picker and future discovery, never an explicit route.
    excluded_models: list[str] = Field(
        default_factory=list, alias="excludedModels", max_length=4096
    )
    workflow: dict[str, Any] | None = Field(default=None, repr=False)

    @field_validator("base_url")
    @classmethod
    def check_url(cls, value: str) -> str:
        parts = urlsplit(value)
        if (
            parts.scheme not in {"http", "https"}
            or not parts.hostname
            or parts.username is not None
            or parts.query
            or parts.fragment
            or "\\" in value
            or any(c.isspace() for c in value)
        ):
            raise ValueError(
                "Use an HTTP(S) base URL without credentials, query or fragment."
            )
        _ = parts.port  # Reject malformed ports before saving credentials.
        return value.rstrip("/")

    @field_validator("api_key")
    @classmethod
    def valid_key(cls, value: SecretStr | None) -> SecretStr | None:
        if value and not re.fullmatch(r"[ -~]{0,8192}", value.get_secret_value()):
            raise ValueError("Invalid API key.")
        return value

    @field_validator("protocol")
    @classmethod
    def known_protocol(cls, value: str) -> str:
        if value not in PROTOCOLS:
            raise ValueError("Unknown provider protocol.")
        return value

    @field_validator("workflow")
    @classmethod
    def api_graph(cls, graph: dict[str, Any] | None) -> dict[str, Any] | None:
        if graph is None:
            return None
        if not graph or not all(
            isinstance(node, dict)
            and isinstance(node.get("inputs"), dict)
            and isinstance(node.get("class_type"), str)
            for node in graph.values()
        ):
            raise ValueError("Use a ComfyUI workflow exported in API format.")
        return graph

    @field_validator("models", "excluded_models")
    @classmethod
    def unique_models(cls, values: list[str]) -> list[str]:
        return list(
            dict.fromkeys(m for m in values if m and len(m) <= 256 and m.isprintable())
        )

    @property
    def key(self) -> str:
        return self.api_key.get_secret_value().strip() if self.api_key else ""

    @property
    def headers(self) -> dict[str, str]:
        if not self.key:
            return {}
        if self.protocol == "mimo_chat_audio":
            return {"api-key": self.key}
        if self.protocol == "autodl_comfyui_h3":
            return {"Authorization": self.key}
        if self.protocol == "veo3":
            return {"x-goog-api-key": self.key}
        return {"Authorization": f"Bearer {self.key}"}

    @property
    def url(self) -> str:
        # Preserve explicit version paths such as /api/v3 and /api/v1.
        if self.protocol == "openai" and not urlsplit(self.base_url).path:
            return self.base_url + "/v1"
        return self.base_url

    def with_saved_key(self, previous: Provider | None) -> Provider:
        updates: dict[str, Any] = {}
        excluded = self.excluded_models
        if previous and (previous.url, previous.protocol) == (self.url, self.protocol):
            if self.api_key is None:
                updates["api_key"] = previous.api_key
            updates["workflow"] = self.workflow or previous.workflow
            if "alternate_names" not in self.model_fields_set:
                updates["alternate_names"] = previous.alternate_names
            # Older clients omit the field. An explicit [] restores all exclusions.
            if "excluded_models" not in self.model_fields_set:
                excluded = previous.excluded_models
                updates["excluded_models"] = excluded
        elif previous:
            if previous.key and self.api_key is None:
                raise ValueError(
                    "Re-enter the API key after changing the endpoint or protocol."
                )
            updates["alternate_names"] = []
        if excluded:
            hidden = set(excluded)
            updates["models"] = [m for m in self.models if m not in hidden]
        return self.model_copy(update=updates)


class VideoOptions(SettingsModel):
    modes: list[
        Literal["text_to_video", "first_frame", "first_last_frame", "all_reference"]
    ] = Field(alias="supportedModes", min_length=1)
    resolutions: list[str] = Field(alias="resolutionOptions", min_length=1)
    ratios: list[str] = Field(alias="ratioOptions", min_length=1)
    minimum: int = Field(alias="minDuration", ge=1)
    maximum: int = Field(alias="maxDuration", ge=1)


class Binding(SettingsModel):
    video_options: VideoOptions | None = Field(default=None, alias="videoOptions")
    provider_id: str = Field(alias="providerId")
    model: str = Field(min_length=1, max_length=256, pattern=r"^[^\x00-\x1f\x7f]+$")


class MediaAlias(Binding):
    capability: Literal["tts", "video"]


@dataclass(frozen=True)
class Target:
    provider: Provider
    model: str

    @property
    def credentials(self) -> tuple[str, str]:
        # SDKs require a nonempty value even for a local unauthenticated endpoint.
        return self.provider.key or "local-no-auth", self.provider.url


class ProviderConfig(SettingsModel):
    revision: str = ""
    providers: list[Provider] = Field(default_factory=list, max_length=128)
    bindings: dict[Capability, Binding] = Field(default_factory=dict)
    aliases: dict[str, MediaAlias] = Field(default_factory=dict, max_length=256)
    overrides: dict[str, Binding] = Field(default_factory=dict, max_length=256)
    embedding_dimensions: int = Field(
        default=1024, ge=1, le=65536, alias="embeddingDimensions"
    )

    def by_id(self) -> dict[str, Provider]:
        return {p.id: p for p in self.providers}

    @model_validator(mode="after")
    def check_bindings(self) -> ProviderConfig:
        providers = self.by_id()
        if len(providers) != len(self.providers):
            raise ValueError("Duplicate provider ID.")
        for feature in self.overrides:
            if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,95}_MODEL", feature):
                raise ValueError("Invalid feature override.")
        for alias in self.aliases:
            if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,255}", alias):
                raise ValueError("Invalid media alias.")
        for purpose, binding in [
            *self.bindings.items(),
            *self.overrides.items(),
            *((item.capability, item) for item in self.aliases.values()),
        ]:
            provider = providers.get(binding.provider_id)
            if not provider:
                raise ValueError(f"Missing provider for {purpose}.")
            capability = "text" if purpose in self.overrides else purpose
            if binding.video_options and (
                capability != "video"
                or binding.video_options.minimum > binding.video_options.maximum
            ):
                raise ValueError("Invalid video options.")
            if capability not in PROTOCOLS[provider.protocol]:
                raise ValueError(f"Incompatible provider for {purpose}.")
        return self

    def target(
        self, capability: str, *, feature: str = "", requested: str = ""
    ) -> Target:
        alias = self.aliases.get(requested)
        if alias and alias.capability == capability:
            return Target(self.by_id()[alias.provider_id], alias.model)
        binding = self.overrides.get(feature) or self.bindings.get(capability)
        if not binding and capability == "storyboard_image":
            binding = self.bindings.get("image")
        if not binding:
            raise ValueError(
                f"No {capability} model selected. Configure it in Settings → Models."
            )
        provider = self.by_id()[binding.provider_id]
        # A catalog choice may override the model, never the credential or host.
        model = (
            requested
            if feature not in self.overrides and requested in provider.models
            else binding.model
        )
        return Target(provider, model)

    def public(self) -> dict[str, Any]:
        data = self.model_dump(
            by_alias=True,
            exclude_none=True,
            exclude={"providers": {"__all__": {"api_key"}}},
        )
        for item, provider in zip(data["providers"], self.providers):
            item["hasKey"] = bool(provider.key)
            item["hasWorkflow"] = bool(item.pop("workflow", None))
        data["protocols"] = PROTOCOLS
        return data


def from_settings(settings: dict[str, str]) -> ProviderConfig:
    return ProviderConfig.model_validate_json(settings.get(SETTINGS_KEY) or "{}")


def active_config() -> ProviderConfig | None:
    if os.environ.get("ST_ORG_EGRESS_MODE") == "1" or not uses_local_ce_runtime():
        return None
    from novelvideo.model_gateway_settings import get_model_gateway_settings

    settings = get_model_gateway_settings()
    return (
        from_settings(settings)
        if settings.get("model_gateway_mode") == MODE_BUILTIN
        else None
    )


def resolve(
    capability: str, *, feature: str = "", requested: str = ""
) -> Target | None:
    """Legacy modes and EE keep their existing credential/egress paths."""
    config = active_config()
    return (
        config.target(capability, feature=feature, requested=requested)
        if config
        else None
    )


class StaleSettings(ValueError):
    pass


def save_config(draft: ProviderConfig) -> ProviderConfig:
    """Compare and replace one snapshot. Secrets never pass through the public DTO."""
    from novelvideo.model_gateway_settings import _connect, _now_iso

    if not uses_local_ce_runtime():
        raise PermissionError("Local model settings require CE.")
    if not draft.bindings:
        raise ValueError("Select at least one default model.")
    conn = _connect()
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT value FROM runtime_settings WHERE key=?", (SETTINGS_KEY,)
            ).fetchone()
            old = ProviderConfig.model_validate_json(row[0] if row else "{}")
            if old.revision != draft.revision:
                raise StaleSettings("Settings have changed. Reload before saving.")
            previous = old.by_id()
            providers = [p.with_saved_key(previous.get(p.id)) for p in draft.providers]
            if any(
                p.protocol == "comfyui_native" and not p.workflow for p in providers
            ):
                raise ValueError("Add a ComfyUI workflow in API format.")
            saved = draft.model_copy(
                update={"revision": uuid4().hex, "providers": providers}
            )
            data = saved.model_dump(by_alias=True)
            for item, provider in zip(data["providers"], providers):
                item["apiKey"] = provider.key
            stamp = _now_iso()
            conn.executemany(
                "INSERT OR REPLACE INTO runtime_settings(key, value, updated_at) VALUES (?, ?, ?)",
                [
                    (SETTINGS_KEY, json.dumps(data, ensure_ascii=False), stamp),
                    ("model_gateway_mode", MODE_BUILTIN, stamp),
                ],
            )
            return saved
    finally:
        conn.close()


def resolve_text(
    feature: str, requested: str = "", capability: str = ""
) -> Target | None:
    if capability == "cognee.llm" and feature == "LLM_MODEL":
        feature = "COGNEE_LLM_MODEL"
    kind = "vision" if "vision" in capability or feature in VISION_FEATURES else "text"
    return resolve(kind, feature=feature, requested=requested)


def image_config(
    requested: str = "", *, storyboard: bool = False
) -> dict[str, str] | None:
    target = resolve("storyboard_image" if storyboard else "image", requested=requested)
    if target is None:
        return None
    key, url = target.credentials
    return {
        "provider": "openai",
        "api_key": key,
        "model": target.model,
        "base_url": url,
    }
