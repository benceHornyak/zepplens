type Transport = (url: string, init: RequestInit & { proxy: string }) => Promise<Response>;

const base = "http://127.0.0.1:11434/api/";
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

function local(model: unknown): model is string {
  return (
    typeof model === "string" && /^[\w][\w.:/-]{0,127}$/.test(model) && !/cloud|\.\./i.test(model)
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// Invoked only after the dashboard's authenticated, same-origin loopback check.
export async function ollamaResponse(request: Request, transport: Transport = fetch) {
  const { action, model, question, summary } = record(await request.json().catch(() => null));
  const list = action === "models";
  const ask =
    action === "ask" && local(model) && typeof question === "string" && typeof summary === "string"
      ? { model, question: question.trim(), summary: summary.trim() }
      : null;
  if (
    !list &&
    (!ask?.question || ask.question.length > 800 || !ask.summary || ask.summary.length > 3000)
  )
    return reply({}, 400);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(list ? 5000 : 90_000)]);
  async function call(path: "tags" | "show" | "generate", body?: object) {
    const response = await transport(base + path, {
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      redirect: "error",
      signal,
      proxy: "",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Ollama unavailable");
    }
    return record(await response.json());
  }
  try {
    const { models } = await call("tags");
    const names: string[] = [];
    if (!Array.isArray(models)) return reply({}, 503);
    for (const item of models) {
      const model = record(item);
      if (
        local(model?.name) &&
        !model.remote_host &&
        !model.remote_model &&
        record(model.details).format === "gguf"
      )
        names.push(model.name);
    }
    if (list) return reply({ models: names });
    if (!ask || !names.includes(ask.model)) return reply({}, 422);
    const info = await call("show", { model: ask.model });
    if (
      info.remote_host ||
      info.remote_model ||
      !record(info.model_info)["general.architecture"] ||
      record(info.details).format !== "gguf"
    )
      return reply({}, 422);
    const result = await call("generate", {
      model: ask.model,
      stream: false,
      think: false,
      options: { num_predict: 480 },
      system:
        "Summarize the supplied activity statistics briefly. Use only these figures, distinguish missing data from zero, and avoid diagnoses or medical advice.",
      prompt: `Archive summary:\n${ask.summary}\n\nQuestion:\n${ask.question}`,
    });
    if (typeof result.response !== "string" || !result.response.trim()) return reply({}, 502);
    return reply({ answer: result.response.trim().slice(0, 8000) });
  } catch {
    return reply({}, signal.aborted ? 504 : 503);
  }
}
