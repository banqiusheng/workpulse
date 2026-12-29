import { z } from "zod";
import type { WorkerEnv } from "../auth";
import type { LlmSettingsPublic } from "../../shared/types";
import { safeJsonParse } from "../utils";

export interface StoredLlmSettings {
  provider: "gemini" | "openai_compatible";
  baseUrl: string;
  fastModel: string;
  reasoningModel: string;
  apiKey?: string;
}

const DEFAULT_LLM_SETTINGS: StoredLlmSettings = {
  provider: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  fastModel: "gemini-2.5-flash",
  reasoningModel: "gemini-2.5-flash",
};

export function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "********";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export async function loadLlmSettings(env: WorkerEnv): Promise<{
  config: StoredLlmSettings;
  effectiveApiKey: string;
  publicView: LlmSettingsPublic;
}> {
  const row = await env.DB.prepare(`SELECT value_json FROM system_settings WHERE key = 'llm_config'`)
    .first<{ value_json: string }>();

  const stored = safeJsonParse<Partial<StoredLlmSettings>>(row?.value_json, {});
  const config: StoredLlmSettings = {
    provider: stored.provider ?? DEFAULT_LLM_SETTINGS.provider,
    baseUrl: (stored.baseUrl || DEFAULT_LLM_SETTINGS.baseUrl).replace(/\/+$/, ""),
    fastModel: stored.fastModel || DEFAULT_LLM_SETTINGS.fastModel,
    reasoningModel: stored.reasoningModel || DEFAULT_LLM_SETTINGS.reasoningModel,
    apiKey: stored.apiKey,
  };

  const dbKey = (config.apiKey ?? "").trim();
  const envKey = (env.LLM_API_KEY ?? "").trim();
  const effectiveApiKey = dbKey || envKey;
  const apiKeySource: LlmSettingsPublic["apiKeySource"] = dbKey
    ? "database"
    : envKey
      ? "env_secret"
      : "none";

  return {
    config,
    effectiveApiKey,
    publicView: {
      provider: config.provider,
      baseUrl: config.baseUrl,
      fastModel: config.fastModel,
      reasoningModel: config.reasoningModel,
      hasApiKey: Boolean(effectiveApiKey),
      apiKeySource,
      apiKeyMasked: maskApiKey(effectiveApiKey),
    },
  };
}

export function parseJsonFromLlmOutput(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue to fence / bracket extraction
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const firstBracket = trimmed.indexOf("[");
  if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
    const lastBracket = trimmed.lastIndexOf("]");
    if (lastBracket > firstBracket) {
      return JSON.parse(trimmed.slice(firstBracket, lastBracket + 1));
    }
  }
  if (firstBrace !== -1) {
    const lastBrace = trimmed.lastIndexOf("}");
    if (lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
  }

  return JSON.parse(trimmed);
}

export async function callStructuredLlm<T>(params: {
  env: WorkerEnv;
  tier: "fast" | "reasoning";
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  overrideSettings?: Partial<StoredLlmSettings>;
}): Promise<T> {
  const { config: loaded, effectiveApiKey } = await loadLlmSettings(params.env);
  const provider = params.overrideSettings?.provider ?? loaded.provider;
  const baseUrl = (params.overrideSettings?.baseUrl ?? loaded.baseUrl).replace(/\/+$/, "");
  const model =
    params.tier === "fast"
      ? (params.overrideSettings?.fastModel ?? loaded.fastModel)
      : (params.overrideSettings?.reasoningModel ?? loaded.reasoningModel);
  const apiKey = (params.overrideSettings?.apiKey ?? effectiveApiKey).trim();

  if (!apiKey) {
    throw new Error("尚未配置 AI 模型 API Key，请管理员前往「系统设置」完成配置");
  }

  let rawOutputText = "";

  if (provider === "gemini") {
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: params.systemPrompt }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: params.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new Error(`Gemini 接口调用失败 (HTTP ${resp.status}): ${errBody.slice(0, 240)}`);
    }

    const payload = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    rawOutputText = payload.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  } else {
    const endpoint = `${baseUrl}/chat/completions`;
    const isAliyunCompatible = baseUrl.includes("aliyuncs.com");
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        ...(isAliyunCompatible ? { enable_thinking: false } : {}),
        messages: [
          {
            role: "system",
            content: `${params.systemPrompt}\n\n请务必仅输出合法的 JSON 对象，不要附加任何多余解释文字。`,
          },
          {
            role: "user",
            content: params.userPrompt,
          },
        ],
      }),
      signal: AbortSignal.timeout(75_000),
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      throw new Error(`模型接口调用失败 (HTTP ${resp.status}): ${errBody.slice(0, 240)}`);
    }

    const payload = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    rawOutputText = payload.choices?.[0]?.message?.content ?? "";
  }

  if (!rawOutputText.trim()) {
    throw new Error("模型返回了空内容，请稍后重试");
  }

  let parsedJson: unknown;
  try {
    parsedJson = parseJsonFromLlmOutput(rawOutputText);
  } catch {
    throw new Error(`模型返回的 JSON 格式解析失败: ${rawOutputText.slice(0, 180)}`);
  }

  const validated = params.schema.safeParse(parsedJson);
  if (!validated.success) {
    const issue = validated.error.issues[0];
    const pathStr = issue?.path?.length ? ` [${issue.path.join(".")}]` : "";
    throw new Error(`模型输出结构不符合契约${pathStr}: ${issue?.message ?? "校验未通过"}`);
  }

  return validated.data;
}
