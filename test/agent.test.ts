import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runAgent, type AgentOptions, type LlmClient } from "../src/llm/agent.ts";
import type { ToolOutcome, ToolRunner } from "../src/llm/tools.ts";

type Message = Anthropic.Beta.BetaMessage;
type CreateParams = Parameters<LlmClient["createMessage"]>[0];

const options: AgentOptions = {
  model: "claude-opus-5-6",
  effort: "medium",
  maxTokens: 1000,
  maxIterations: 4,
  refusalFallback: true,
};

/** A canned API response; only the fields the loop reads are filled in. */
function response(
  stop_reason: Message["stop_reason"],
  content: unknown[],
  usage: Partial<Message["usage"]> = {},
): Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    stop_reason,
    content,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
  } as unknown as Message;
}

const text = (value: string) => ({ type: "text", text: value });
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

/** A fake model that replays scripted responses and records every request it receives. */
function scriptedLlm(script: Message[]) {
  const requests: CreateParams[] = [];
  const llm: LlmClient = {
    createMessage: async (params) => {
      // Snapshot the messages: the loop keeps appending to the same array.
      requests.push({ ...params, messages: structuredClone(params.messages) });
      const next = script.shift();
      if (!next) throw new Error("the fake model ran out of scripted responses");
      return next;
    },
  };
  return { llm, requests };
}

const hit = (source: string, heading: string, score: number) => ({
  chunkId: 1,
  source,
  title: source,
  heading,
  content: "passage text",
  score,
});

const outcome = (content: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({
  content,
  isError: false,
  hits: [],
  ...extra,
});

describe("runAgent", () => {
  it("answers directly when the model needs no tools", async () => {
    const { llm, requests } = scriptedLlm([response("end_turn", [text("Hello!")])]);
    const runTool: ToolRunner = async () => {
      throw new Error("no tool should run");
    };

    const result = await runAgent({ llm, runTool, options }, [], "hi");

    expect(result.answer).toBe("Hello!");
    expect(result.stopReason).toBe("end_turn");
    expect(result.usage).toMatchObject({ iterations: 1, toolCalls: 0, inputTokens: 100, outputTokens: 20 });
    expect(requests).toHaveLength(1);
    expect(result.messages).toHaveLength(2); // the question and the answer
  });

  it("runs the requested tool, sends the result back, then returns the final answer", async () => {
    const { llm, requests } = scriptedLlm([
      response("tool_use", [toolUse("call_1", "search_knowledge_base", { query: "annual leave days" })]),
      response("end_turn", [text("You get 15 days [leave-policy.md].")], { input_tokens: 300, output_tokens: 40 }),
    ]);
    const calls: Array<[string, unknown]> = [];
    const runTool: ToolRunner = async (name, input) => {
      calls.push([name, input]);
      return outcome("<passage>15 days</passage>", {
        hits: [hit("leave-policy.md", "Annual leave", 0.9), hit("remote-work.md", "Office days", 0.4)],
      });
    };

    const result = await runAgent({ llm, runTool, options }, [], "How many leave days?");

    expect(calls).toEqual([["search_knowledge_base", { query: "annual leave days" }]]);

    // The second request carries the assistant's tool call and our tool_result, matched by id.
    const second = requests[1]!.messages;
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(second[2]!.content).toEqual([
      { type: "tool_result", tool_use_id: "call_1", content: "<passage>15 days</passage>" },
    ]);

    expect(result.answer).toBe("You get 15 days [leave-policy.md].");
    expect(result.usage).toMatchObject({ iterations: 2, toolCalls: 1, inputTokens: 400, outputTokens: 60 });
    // 400 input * $4/M + 60 output * $20/M
    expect(result.usage.costUsd).toBeCloseTo(0.0028);
    expect(result.sources).toEqual([
      { source: "leave-policy.md", heading: "Annual leave", score: 0.9, cited: true },
      { source: "remote-work.md", heading: "Office days", score: 0.4, cited: false },
    ]);
  });

  it("returns the results of parallel tool calls together in one user message", async () => {
    const { llm, requests } = scriptedLlm([
      response("tool_use", [
        toolUse("call_a", "search_knowledge_base", { query: "sick leave" }),
        toolUse("call_b", "list_documents", {}),
      ]),
      response("end_turn", [text("done")]),
    ]);
    const runTool: ToolRunner = async (name) => outcome(`result of ${name}`);

    await runAgent({ llm, runTool, options }, [], "q");

    const toolResults = requests[1]!.messages[2]!.content;
    expect(toolResults).toEqual([
      { type: "tool_result", tool_use_id: "call_a", content: "result of search_knowledge_base" },
      { type: "tool_result", tool_use_id: "call_b", content: "result of list_documents" },
    ]);
  });

  it("reports a failed tool to the model as an error result instead of throwing", async () => {
    const { llm, requests } = scriptedLlm([
      response("tool_use", [toolUse("call_1", "read_document", { source: "missing.md" })]),
      response("end_turn", [text("That document does not exist.")]),
    ]);
    const runTool: ToolRunner = async () => outcome("No document with that source.", { isError: true });

    const result = await runAgent({ llm, runTool, options }, [], "read missing.md");

    expect(requests[1]!.messages[2]!.content).toEqual([
      { type: "tool_result", tool_use_id: "call_1", content: "No document with that source.", is_error: true },
    ]);
    expect(result.stopReason).toBe("end_turn");
  });

  it("stops after maxIterations and leaves the stored conversation unchanged", async () => {
    const loop = () => response("tool_use", [toolUse("call_x", "search_knowledge_base", { query: "again" })]);
    const { llm, requests } = scriptedLlm([loop(), loop(), loop(), loop(), loop()]);
    const history = [{ role: "user" as const, content: "earlier" }, { role: "assistant" as const, content: "ok" }];

    const result = await runAgent({ llm, runTool: async () => outcome("nothing"), options }, history, "q");

    expect(requests).toHaveLength(options.maxIterations);
    expect(result.stopReason).toBe("max_iterations");
    expect(result.messages).toBe(history);
  });

  it("does not run tool calls from a turn that ended in a refusal", async () => {
    const { llm } = scriptedLlm([
      response("refusal", [toolUse("call_1", "search_knowledge_base", { query: "cut off" })]),
    ]);
    let ran = false;
    const runTool: ToolRunner = async () => {
      ran = true;
      return outcome("x");
    };

    const result = await runAgent({ llm, runTool, options }, [], "q");

    expect(ran).toBe(false);
    expect(result.stopReason).toBe("refusal");
    expect(result.answer).toMatch(/declined/);
    expect(result.messages).toEqual([]);
  });

  it("keeps earlier turns in the request and appends the new turn to the history", async () => {
    const { llm, requests } = scriptedLlm([response("end_turn", [text("second answer")])]);
    const history = [
      { role: "user" as const, content: "first question" },
      { role: "assistant" as const, content: "first answer" },
    ];

    const result = await runAgent({ llm, runTool: async () => outcome("x"), options }, history, "second question");

    expect(requests[0]!.messages.map((m) => m.content)).toEqual(["first question", "first answer", "second question"]);
    expect(result.messages).toHaveLength(4);
    expect(history).toHaveLength(2); // the caller's array is not mutated
  });

  it("sends the fallback option only when it is enabled", async () => {
    const on = scriptedLlm([response("end_turn", [text("a")])]);
    await runAgent({ llm: on.llm, runTool: async () => outcome("x"), options }, [], "q");
    expect(on.requests[0]).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });

    const off = scriptedLlm([response("end_turn", [text("a")])]);
    await runAgent(
      { llm: off.llm, runTool: async () => outcome("x"), options: { ...options, refusalFallback: false } },
      [],
      "q",
    );
    expect(off.requests[0]).not.toHaveProperty("fallbacks");
    expect(off.requests[0]).not.toHaveProperty("betas");
  });

  it("reports an unknown cost when a call was served by a model without a price", async () => {
    const served = response("end_turn", [text("a")]);
    (served as { model: string }).model = "some-future-model";
    const { llm } = scriptedLlm([served]);

    const result = await runAgent({ llm, runTool: async () => outcome("x"), options }, [], "q");

    expect(result.usage.costUsd).toBeNull();
    expect(result.usage.model).toBe("some-future-model");
  });
});
