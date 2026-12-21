// OpenAI Responses client. Same constraints as guild-review: tools disabled,
// store false, project header when GUILD_OPENAI_PROJECT is set. Never log keys.

const MODELS = new Set(["gpt-6.2-sol", "gpt-6-luna"]);

export function growthModel(value) {
  const model = String(value || "gpt-6.2-sol").trim() || "gpt-6.2-sol";
  return MODELS.has(model) ? model : "";
}

export async function checkCatalog({ key, project, model, request = fetch, signal }) {
  if (!key) return { ok: false, reason: "missing_key" };
  const headers = { Authorization: "Bearer " + key };
  if (project) headers["OpenAI-Project"] = project;
  const response = await request("https://api.openai.com/v1/models", {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    headers,
  });
  if (!response.ok || response.redirected) return { ok: false, reason: "catalog" };
  const body = await response.json().catch(() => null);
  const listed = Array.isArray(body?.data) && body.data.some(row => row?.id === model);
  return { ok: true, listed };
}

function outputText(body) {
  if (body?.status !== "completed" || body.error || !Array.isArray(body.output)) return "";
  const parts = body.output.filter(item => item?.type === "message" && item.role === "assistant")
    .flatMap(item => Array.isArray(item.content) ? item.content : []);
  if (parts.some(part => part?.type === "refusal")) return "";
  return parts.filter(part => part?.type === "output_text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim();
}

export async function respondJson({
  key, project, model, instructions, input, schema, name = "x_growth",
  request = fetch, signal, maxTokens = 800,
}) {
  if (!key || !model) return null;
  const headers = {
    Authorization: "Bearer " + key,
    "Content-Type": "application/json",
  };
  if (project) headers["OpenAI-Project"] = project;
  const timeout = AbortSignal.timeout(90000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await request("https://api.openai.com/v1/responses", {
      method: "POST",
      redirect: "error",
      signal: deadline,
      headers,
      body: JSON.stringify({
        model,
        store: false,
        tools: [],
        tool_choice: "none",
        max_output_tokens: maxTokens,
        reasoning: { effort: "low" },
        text: schema ? { format: { type: "json_schema", name, strict: true, schema } } : undefined,
        instructions,
        input: typeof input === "string" ? input : JSON.stringify(input),
      }),
    });
    if (!response.ok || response.redirected) return null;
    const text = outputText(await response.json());
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}
