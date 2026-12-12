import { expect, test } from "bun:test";
import { ollamaResponse } from "./ollama";

const ask = {
  action: "ask",
  model: "local:1b",
  question: "Compare these weeks",
  summary: "Training days 4",
};
function request(input: object) {
  return new Request("http://127.0.0.1/api/v1/ollama", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
const model = {
  name: ask.model,
  details: { format: "gguf" },
  model_info: { "general.architecture": "llama" },
};
test("local generation validates the installed model before sending the summary", async () => {
  const paths: string[] = [];
  const response = await ollamaResponse(request(ask), async (url, init) => {
    expect(init.redirect).toBe("error");
    expect(url.startsWith("http://127.0.0.1:11434/api/")).toBe(true);
    const name = url.split("/").pop() ?? "";
    paths.push(name);
    expect(String(init.body).includes(ask.summary)).toBe(name === "generate");
    return Response.json(
      name === "tags" ? { models: [model] } : name === "show" ? model : { response: "Four days." },
    );
  });
  expect(paths).toEqual(["tags", "show", "generate"]);
  expect(await response.json()).toEqual({ answer: "Four days." });
});
test("rejects remote models and malformed prompts without sharing any data", async () => {
  for (const patch of [
    { model: "abc:cloud" },
    { question: " " },
    { summary: "x".repeat(3001) },
    { model: "unlisted" },
    {},
  ]) {
    let shared = false;
    const response = await ollamaResponse(request({ ...ask, ...patch }), async (url, init) => {
      shared ||= String(init.body).includes(ask.summary);
      return Response.json(
        url.endsWith("tags")
          ? { models: [model] }
          : { ...model, remote_host: "https://example.invalid" },
      );
    });
    expect(response.ok).toBe(false);
    expect(shared).toBe(false);
  }
});
test("lists only local models and redacts service errors", async () => {
  const response = await ollamaResponse(request({ action: "models" }), async () =>
    Response.json({
      models: [
        model,
        { ...model, name: "test:cloud" },
        { ...model, name: "remote", remote_model: "other" },
      ],
    }),
  );
  expect(await response.json()).toEqual({ models: [model.name] });
  const failure = await ollamaResponse(request(ask), async () => {
    throw new Error("Private");
  });
  expect(failure.status).toBe(503);
  expect(await failure.text()).not.toContain("Private");
});
