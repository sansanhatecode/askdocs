import { randomUUID, timingSafeEqual } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import type pg from "pg";
import { z } from "zod";
import { runAgent, type AgentOptions, type LlmClient } from "./llm/agent.ts";
import { createToolRunner } from "./llm/tools.ts";
import type { Embedder } from "./rag/embedder.ts";
import { ingestDocument } from "./rag/ingest.ts";
import { listDocuments } from "./rag/retriever.ts";
import { getUsageSummary, recordUsage } from "./usage.ts";

export interface AppDeps {
  pool: pg.Pool;
  embedder: Embedder;
  llm: LlmClient;
  agentOptions: AgentOptions;
  topK: number;
  chatRateLimitPerMin: number;
  /** When set, every route except /health requires "Authorization: Bearer <token>". */
  apiToken?: string;
}

type History = Parameters<typeof runAgent>[1];

interface Session {
  messages: History;
  busy: boolean;
  lastUsedAt: number;
}

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 500;

const ChatBody = z.object({
  question: z.string().trim().min(1).max(4000),
  sessionId: z.uuid().optional(),
});

const DocumentBody = z.object({
  // A plain relative name such as "hr/leave-policy.md": no absolute paths, no "..".
  source: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[\w.-]+(\/[\w.-]+)*$/, "use a relative name like hr/leave-policy.md")
    .refine((s) => !s.split("/").includes(".."), "must not contain '..'"),
  content: z.string().min(1).max(500_000),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Conversation state lives in memory, which is enough for a single process.
  // Several instances behind a load balancer would need a shared store such as Redis.
  const sessions = new Map<string, Session>();
  const dropExpiredSessions = () => {
    const cutoff = Date.now() - SESSION_TTL_MS;
    for (const [id, session] of sessions) {
      if (session.lastUsedAt < cutoff && !session.busy) sessions.delete(id);
    }
  };

  app.get("/health", async (_req, res) => {
    await deps.pool.query("SELECT 1");
    res.json({ status: "ok" });
  });

  app.use(requireToken(deps.apiToken));

  app.get("/documents", async (_req, res) => {
    res.json({ documents: await listDocuments(deps.pool) });
  });

  app.post("/documents", async (req, res) => {
    const body = DocumentBody.parse(req.body);
    const result = await ingestDocument(deps.pool, deps.embedder, { source: body.source, text: body.content });
    res.status(result.status === "created" ? 201 : 200).json(result);
  });

  app.get("/usage", async (_req, res) => {
    res.json(await getUsageSummary(deps.pool));
  });

  // Every chat request costs tokens, so this is the endpoint that gets a rate limit.
  const chatLimiter = rateLimit({
    windowMs: 60_000,
    limit: deps.chatRateLimitPerMin,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many requests. Try again in a minute." },
  });

  app.post("/chat", chatLimiter, async (req, res) => {
    const body = ChatBody.parse(req.body);
    dropExpiredSessions();

    let sessionId = body.sessionId;
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && !session) throw new HttpError(404, "Unknown or expired sessionId. Omit it to start a new conversation.");
    const isNewSession = !session;
    if (!session) {
      if (sessions.size >= MAX_SESSIONS) throw new HttpError(503, "Too many active conversations. Try again later.");
      sessionId = randomUUID();
      session = { messages: [], busy: false, lastUsedAt: Date.now() };
      sessions.set(sessionId, session);
    }
    // Two requests on one conversation at once would interleave their turns.
    if (session.busy) throw new HttpError(409, "This conversation is still answering the previous question.");

    session.busy = true;
    try {
      const result = await runAgent(
        {
          llm: deps.llm,
          runTool: createToolRunner({ db: deps.pool, embedder: deps.embedder, topK: deps.topK }),
          options: deps.agentOptions,
          onModelCall: (entry) => console.log(JSON.stringify({ ...entry, session_id: sessionId })),
        },
        session.messages,
        body.question,
      );
      session.messages = result.messages;
      await recordUsage(deps.pool, result);
      res.json({
        sessionId,
        answer: result.answer,
        stopReason: result.stopReason,
        sources: result.sources,
        usage: result.usage,
      });
    } catch (error) {
      // A conversation whose first question failed has nothing worth keeping.
      if (isNewSession) sessions.delete(sessionId!);
      throw error;
    } finally {
      session.busy = false;
      session.lastUsedAt = Date.now();
    }
  });

  app.use(errorHandler);
  return app;
}

function requireToken(token: string | undefined): RequestHandler {
  return (req, _res, next) => {
    if (!token) return next();
    const given = Buffer.from(req.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
    const expected = Buffer.from(token);
    // Constant-time comparison, so response timing does not leak how much of the token matched.
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return next(new HttpError(401, "Missing or invalid API token."));
    }
    next();
  };
}

/** Map failures to HTTP statuses. Upstream details are logged, not returned to the caller. */
const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    res.status(400).json({ error: "Invalid request body.", details: z.flattenError(error).fieldErrors });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ error: "Request body is not valid JSON." });
    return;
  }

  console.error(JSON.stringify({ event: "request_error", name: errorName(error), message: errorText(error) }));

  // Most specific first. The SDK has already retried 429s and 5xx with backoff by this point.
  if (error instanceof Anthropic.RateLimitError) {
    res.status(429).json({ error: "The language model is rate limited right now. Try again shortly." });
  } else if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    res.status(503).json({ error: "The server's language model credentials are missing or invalid." });
  } else if (error instanceof Anthropic.APIConnectionError) {
    res.status(502).json({ error: "Could not reach the language model service." });
  } else if (error instanceof Anthropic.APIError) {
    res.status(502).json({ error: "The language model service returned an error." });
  } else if (error instanceof Anthropic.AnthropicError) {
    // Raised before any request is sent, e.g. when no credentials are configured.
    res.status(503).json({ error: "The language model client is not configured. Check the server credentials." });
  } else {
    res.status(500).json({ error: "Internal server error." });
  }
};

const errorName = (error: unknown) => (error instanceof Error ? error.constructor.name : typeof error);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
