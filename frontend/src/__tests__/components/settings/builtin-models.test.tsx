// SPDX-License-Identifier: Elastic-2.0
// Copyright (c) 2026 ClaymoreLab
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { zhT } from "@/__tests__/helpers/i18n-fixtures";
import { BuiltinModels } from "@/components/settings/builtin-models";
import type { BuiltinConfig } from "@/lib/queries/model-gateway";

const { save, test } = vi.hoisted(() => ({ save: vi.fn(), test: vi.fn() }));
vi.mock("@/lib/queries/model-gateway", () => ({ saveBuiltinConfig: save, testBuiltinProvider: test }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: zhT }) }));

const config: BuiltinConfig = {
  revision: "v1",
  providers: [
    {
      id: "a",
      name: "A",
      protocol: "openai",
      baseUrl: "https://a.invalid/v1",
      hasKey: true,
      hasWorkflow: false,
      models: ["demo"],
    },
  ],
  protocols: {
    openai: [
      "agent",
      "text",
      "vision",
      "image",
      "storyboard_image",
      "video",
      "tts",
      "music",
      "embedding",
    ],
    mimo_chat_audio: ["tts"],
  },
  bindings: { agent: { providerId: "a", model: "demo" } },
  overrides: {},
  embeddingDimensions: 1024,
};
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function panel(name: string) {
  fireEvent.click(screen.getByRole("tab", { name }));
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("direct model settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("only offers direct model configuration with a shared Save action", () => {
    render(<BuiltinModels active config={config} onSaved={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "默认模型" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(screen.getByLabelText("Agent 对话 模型名称")).toHaveValue("demo");
    panel("按功能覆盖");
    expect(screen.getByRole("button", { name: "保存更改" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: /官方|第三方|自定义|混合/ })).toBeNull();
  });

  it("restores the correct text or vision default when clearing a feature override", async () => {
    const defaults = {
      ...config,
      bindings: {
        text: { providerId: "a", model: "writer" },
        vision: { providerId: "a", model: "vision" },
      },
      overrides: {
        SCENE_OVERLAP_ANALYSIS_MODEL: { providerId: "a", model: "scene" },
        COGNEE_LLM_MODEL: { providerId: "a", model: "knowledge" },
      },
    };
    save.mockResolvedValue(defaults);
    render(<BuiltinModels active config={defaults} onSaved={vi.fn()} />);
    panel("按功能覆盖");
    change("场景重叠分析", "");
    change("知识抽取", "");
    expect(screen.getByLabelText("场景重叠分析 模型名称")).toHaveAttribute("placeholder", "vision");
    expect(screen.getByLabelText("知识抽取 模型名称")).toHaveAttribute("placeholder", "writer");
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].overrides).toEqual({});
    expect(save.mock.calls[0][0].bindings).toEqual(defaults.bindings);
  });

  it("saves multiple endpoints and manual assignments without probing a model", async () => {
    const onSaved = vi.fn();
    save.mockResolvedValue(config);
    render(<BuiltinModels active config={config} onSaved={onSaved} />);
    panel("模型服务");
    click("添加服务");
    change("服务名称", "Studio");
    change("Base URL", "https://b.invalid/v1");
    change("API Key", "fresh");
    panel("默认模型");
    const select = screen.getByLabelText("文本") as HTMLSelectElement;
    change("文本", select.options[2].value);
    change("文本 模型名称", "custom-model");
    click("保存更改");
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    const input = save.mock.calls[0][0];
    expect(input.providers[0].apiKey).toBeUndefined();
    expect(input.providers[1].apiKey).toBe("fresh");
    expect(input.bindings.text).toEqual({ providerId: input.providers[1].id, model: "custom-model" });
    expect(test).not.toHaveBeenCalled();
    panel("模型服务");
    expect((screen.getByLabelText("API Key") as HTMLInputElement).value).toBe("");
  });

  it("finds migrated providers by alias and model, including incompatible protocols", () => {
    const imported: BuiltinConfig = {
      ...config,
      providers: [
        { ...config.providers[0], alternateNames: ["旧渠道"] },
        {
          ...config.providers[0],
          id: "m",
          name: "语音站",
          protocol: "mimo_chat_audio",
          models: ["tts-xyz"],
        },
      ],
    };
    render(<BuiltinModels active config={imported} onSaved={vi.fn()} />);
    const select = screen.getByLabelText("Agent 对话") as HTMLSelectElement;
    expect(Array.from(select.options, (option) => option.value)).toEqual(["", "a", "m"]);
    expect(select.options[2].disabled).toBe(true);
    expect(select.options[2].parentElement?.getAttribute("label")).toBe("协议不支持此用途");
    panel("模型服务");
    change("搜索服务或模型", "旧渠道");
    expect(screen.getByRole("button", { name: /旧渠道/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /语音站/ })).toBeNull();
    change("搜索服务或模型", "TTS-xyz");
    fireEvent.click(screen.getByRole("button", { name: /语音站/ }));
    expect((screen.getByLabelText("服务名称") as HTMLInputElement).value).toBe("语音站");
    panel("默认模型");
    expect((screen.getByLabelText("Agent 对话") as HTMLSelectElement).value).toBe("a");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps imported models when discovery only returns part of the catalog", async () => {
    const imported = { ...config, providers: [{ ...config.providers[0], alternateNames: ["Old"] }] };
    save.mockResolvedValue(imported);
    test.mockResolvedValueOnce({ models: ["fresh", "fresh"] });
    render(<BuiltinModels active config={imported} onSaved={vi.fn()} />);
    panel("模型服务");
    click("连接并获取模型");
    fireEvent.click(await screen.findByRole("checkbox", { name: /全选新模型/ }));
    click("加入列表 (1)");
    await screen.findByText(/已连接/);
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const provider = save.mock.calls[0][0].providers[0];
    expect(provider.models).toEqual(["demo", "fresh"]);
    expect(provider.alternateNames).toEqual(["Old"]);
    expect(provider.apiKey).toBeUndefined();
  });

  it("removes a model from one provider, skips it on sync, and restores it after reload", async () => {
    const initial = {
      ...config,
      providers: [
        { ...config.providers[0], models: ["demo", "unused"] },
        { ...config.providers[0], id: "b", name: "B", models: ["unused"] },
      ],
    };
    const saved = {
      ...initial,
      revision: "v2",
      providers: [
        { ...initial.providers[0], models: ["demo", "new"], excludedModels: ["unused"] },
        initial.providers[1],
      ],
    };
    test.mockResolvedValueOnce({ models: ["unused", "new", "new"] });
    save.mockResolvedValueOnce(saved).mockResolvedValueOnce(initial);
    const view = render(<BuiltinModels active config={initial} onSaved={vi.fn()} />);
    panel("模型服务");
    fireEvent.click(screen.getByRole("button", { name: /管理模型/ }));
    change("搜索模型名称", "UNUsed");
    expect(screen.queryByRole("button", { name: "移除 demo" })).toBeNull();
    click("移除 unused");
    expect(screen.queryByText("unused")).toBeNull();
    expect(screen.getByRole("button", { name: "已移除 1" })).toBeVisible();
    click("连接并获取模型");
    fireEvent.click(await screen.findByRole("checkbox", { name: /全选新模型/ }));
    expect(screen.getByRole("checkbox", { name: "unused" })).not.toBeChecked();
    click("加入列表 (1)");
    await screen.findByText("已连接，共 2 个可选模型，新增 1 个");
    change("搜索模型名称", "");
    expect(screen.queryByRole("button", { name: "移除 unused" })).toBeNull();
    expect(screen.getByRole("button", { name: "移除 new" })).toBeVisible();
    click("保存更改");
    await screen.findByText(/已保存并启用/);
    const input = save.mock.calls[0][0];
    expect(input.providers[0]).toMatchObject({ models: ["demo", "new"], excludedModels: ["unused"] });
    expect(input.providers[1].models).toEqual(["unused"]);
    expect(input.providers[0].apiKey).toBeUndefined();
    expect(input.bindings).toEqual(initial.bindings);
    view.unmount();

    render(<BuiltinModels active config={saved} onSaved={vi.fn()} />);
    panel("模型服务");
    fireEvent.click(screen.getByRole("button", { name: /管理模型/ }));
    click("已移除 1");
    click("恢复 unused");
    expect(screen.getByRole("button", { name: "移除 unused" })).toBeVisible();
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0].providers[0]).toMatchObject({
      models: ["demo", "new", "unused"],
      excludedModels: [],
    });
  });

  it("can remove the last candidate without clearing an active binding and undo the draft", () => {
    render(<BuiltinModels active config={config} onSaved={vi.fn()} />);
    panel("模型服务");
    fireEvent.click(screen.getByRole("button", { name: /管理模型/ }));
    expect(screen.getByText("使用中")).toBeVisible();
    click("移除 demo");
    expect(screen.getByText("没有可显示的模型")).toBeVisible();
    panel("默认模型");
    expect(screen.getByLabelText("Agent 对话 模型名称")).toHaveValue("demo");
    expect(screen.getByRole("button", { name: "Agent 对话 模型名称 选择模型" })).toBeDisabled();
    click("重置");
    expect(screen.getByRole("button", { name: "Agent 对话 模型名称 选择模型" })).toBeEnabled();
    expect(save).not.toHaveBeenCalled();
  });

  it("removes selected, matching or all candidates without deleting the service", async () => {
    const start = {
      ...config,
      providers: [{ ...config.providers[0], models: ["demo", "a1", "a2", "b"] }],
    };
    save.mockResolvedValueOnce(start);
    render(<BuiltinModels active config={start} onSaved={vi.fn()} />);
    panel("模型服务");
    fireEvent.click(screen.getByRole("button", { name: /管理模型/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "a1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "b" }));
    click("移除所选 2");
    expect(screen.queryByRole("checkbox", { name: "b" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "demo" })).not.toBeChecked();
    change("搜索模型名称", "a2");
    click("移除匹配项 1");
    change("搜索模型名称", "");
    click("全部移除 1");
    click("已移除 4");
    click("全部恢复 4");
    click("全部移除 4");
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const input = save.mock.calls[0][0];
    expect(input.providers[0].models).toEqual([]);
    expect(input.providers[0].excludedModels.sort()).toEqual(["a1", "a2", "b", "demo"]);
    expect(input.bindings).toEqual(config.bindings);
  });

  it("previews sync results, cancels without edits, and adds only the chosen IDs", async () => {
    const start = {
      ...config,
      providers: [{ ...config.providers[0], excludedModels: ["hidden", "old"] }],
    };
    save.mockResolvedValueOnce(start);
    const response = { models: ["demo", "hidden", "image-1", "image-2", "text", "old"] };
    test.mockResolvedValueOnce(response).mockResolvedValueOnce(response);
    render(<BuiltinModels active config={start} onSaved={vi.fn()} />);
    panel("模型服务");
    click("连接并获取模型");
    expect(await screen.findByRole("checkbox", { name: "demo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "加入列表 (0)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "text" }));
    click("取消");
    expect(screen.getByRole("button", { name: /管理模型.*模型 1/ })).toBeVisible();
    click("连接并获取模型");
    expect(await screen.findByRole("checkbox", { name: "text" })).not.toBeChecked();
    change("搜索模型名称", "image");
    fireEvent.click(screen.getByRole("checkbox", { name: /全选新模型/ }));
    change("搜索模型名称", "");
    fireEvent.click(screen.getByRole("checkbox", { name: "hidden" }));
    click("加入列表 (3)");
    expect(save).not.toHaveBeenCalled();
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].providers[0]).toMatchObject({
      models: ["demo", "image-1", "image-2", "hidden"],
      excludedModels: ["old"],
    });
  });

  it("keeps migrated media routes and the voice when saving a different default", async () => {
    const imported: BuiltinConfig = {
      ...config,
      providers: [
        ...config.providers,
        { ...config.providers[0], id: "m", name: "MiMo", protocol: "mimo_chat_audio", voice: "白桦" },
      ],
      aliases: {
        "DC-voice-design": { capability: "tts", providerId: "m", model: "tts-voicedesign" },
      },
    };
    save.mockResolvedValue(imported);
    render(<BuiltinModels active config={imported} onSaved={vi.fn()} />);
    change("Agent 对话 模型名称", "new-model");
    click("保存更改");
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].aliases).toEqual(imported.aliases);
    expect(save.mock.calls[0][0].providers[1].voice).toBe("白桦");
  });

  it("protects saved keys on endpoint changes and probes Responses only on request", async () => {
    test.mockResolvedValueOnce({ agent: true });
    render(<BuiltinModels active config={config} onSaved={vi.fn()} />);
    panel("模型服务");
    change("Base URL", "https://new.invalid");
    click("连接并获取模型");
    expect(test).not.toHaveBeenCalled();
    click("重置");
    panel("默认模型");
    click("测试 Agent");
    await screen.findByText("Agent 流式工具调用测试通过");
    expect(test).toHaveBeenCalledWith(expect.objectContaining({ id: "a", apiKey: undefined }), "demo");
  });

  it("allows a first connection, a manual model, and a stale-save retry", async () => {
    save.mockRejectedValueOnce(new Error("409"));
    test.mockResolvedValueOnce({ models: ["model-x"] });
    render(
      <BuiltinModels
        active={false}
        config={{ ...config, providers: [], bindings: {}, revision: "" }}
        onSaved={vi.fn()}
      />,
    );
    change("服务名称", "local");
    change("Base URL", "http://localhost:8081");
    click("连接并获取模型");
    fireEvent.click(await screen.findByRole("checkbox", { name: /全选新模型/ }));
    click("加入列表 (1)");
    await screen.findByText(/已连接/);
    expect(test.mock.calls[0][1]).toBeUndefined();
    panel("默认模型");
    const select = screen.getByLabelText("视觉理解") as HTMLSelectElement;
    change("视觉理解", select.options[1].value);
    change("视觉理解 模型名称", "model-y");
    click("保存并启用");
    await screen.findByText(/配置已更新/);
    expect(save.mock.calls[0][0].providers[0].models).toEqual(["model-x"]);
  });
});
