import express from "express";
import http from "http";
import os from "os";
import path from "path";
import { createServer as createViteServer } from "vite";
import {
  GoogleGenAI,
  Type,
} from "@google/genai";
import {
  createAgentSession,
  defineTool,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type as TB } from "typebox";
import { WebSocketServer, WebSocket } from "ws";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json({ limit: "10mb" }));

const MODEL_ID = "gemini-4-hydrogen";

function getApiKey(): string | undefined {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === "MOCK_KEY") return undefined;
  return key;
}

function getGeminiClient(): GoogleGenAI {
  const key = getApiKey();
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function formatGeminiError(err: any): { status: number; message: string } {
  const raw = err?.message || String(err);
  const statusCode = err?.status || err?.code;

  if (raw.includes("GEMINI_API_KEY is not configured")) {
    return { status: 400, message: raw };
  }
  if (
    statusCode === 403 ||
    raw.includes("PERMISSION_DENIED") ||
    raw.includes("API_KEY_INVALID") ||
    statusCode === 400
  ) {
    if (raw.includes("API_KEY_INVALID") || raw.includes("PERMISSION_DENIED")) {
      return {
        status: statusCode === 403 ? 403 : 400,
        message:
          "Invalid or unauthorized Gemini API key. Please check your key in Settings > Secrets.",
      };
    }
  }
  if (statusCode === 429 || raw.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message:
        "Rate limit or quota exceeded (429). Please wait a moment and try again, or verify your billing settings in Settings > Secrets.",
    };
  }
  if (statusCode === 404 || raw.includes("NOT_FOUND")) {
    return {
      status: 404,
      message: `Model "${MODEL_ID}" was not found or is unavailable: ${raw}`,
    };
  }
  if (statusCode === 503 || raw.includes("UNAVAILABLE") || raw.includes("high demand")) {
    return {
      status: 503,
      message:
        "The Gemini model is temporarily experiencing high demand (503). Please try again in a moment.",
    };
  }
  return { status: 500, message: raw || "Internal AI agent error" };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: any;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const status = err?.status || err?.code;
      const msg = err?.message || "";
      const isTransient =
        status === 429 ||
        status === 503 ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("RESOURCE_EXHAUSTED");
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

function resolvePiThinkingLevel(depth?: string): "low" | "high" | "xhigh" {
  switch (depth) {
    case "LOW":
      return "low";
    case "XHIGH":
      return "xhigh";
    case "HIGH":
    default:
      return "high";
  }
}

interface VirtualWorkspaceFile {
  path: string;
  name: string;
  content: string;
  isFolder: boolean;
}

function runStaticLintOnFile(name: string, content: string) {
  const issues: Array<{ line: number; severity: string; message: string; source: string }> = [];
  const lines = content.split("\n");
  const lower = name.toLowerCase();
  const isJS =
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx");
  const isHTML = lower.endsWith(".html") || lower.endsWith(".htm");
  const isPy = lower.endsWith(".py");
  const isJSON = lower.endsWith(".json");

  if (isJSON) {
    try {
      JSON.parse(content);
    } catch (e: any) {
      issues.push({
        line: 1,
        severity: "error",
        message: `Invalid JSON syntax: ${e.message}`,
        source: "JSON-Validator",
      });
    }
  }

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    if (isPy) {
      const trimmed = line.trim();
      if (
        (trimmed.startsWith("if ") ||
          trimmed.startsWith("elif ") ||
          trimmed.startsWith("while ") ||
          trimmed.startsWith("for ") ||
          trimmed.startsWith("def ")) &&
        !trimmed.endsWith(":") &&
        !trimmed.endsWith("\\")
      ) {
        issues.push({
          line: lineNum,
          severity: "error",
          message: "Missing colon (:) at end of Python statement.",
          source: "PyLint",
        });
      }
    }
    if (isJS) {
      if (line.includes("alert(")) {
        issues.push({
          line: lineNum,
          severity: "warning",
          message: "Avoid raw alert() calls; prefer non-blocking UI notifications.",
          source: "ESLint (no-alert)",
        });
      }
      if (line.includes("if") && line.includes("(") && !line.includes(")") && !line.includes("{")) {
        issues.push({
          line: lineNum,
          severity: "error",
          message: "Missing matching parenthesis or scope brackets on conditional.",
          source: "ESLint (syntax-error)",
        });
      }
      if (line.includes("==") && !line.includes("===") && !line.includes("!==")) {
        issues.push({
          line: lineNum,
          severity: "warning",
          message: "Expected '===' instead of '=='.",
          source: "ESLint (eqeqeq)",
        });
      }
    }
    if (isHTML && lineNum === 1 && !line.toLowerCase().includes("<!doctype")) {
      issues.push({
        line: 1,
        severity: "warning",
        message: "HTML document should start with <!doctype html>.",
        source: "HTML-Validator",
      });
    }
  });

  // Basic brace/paren balance check for JS/CSS
  if (isJS || lower.endsWith(".css")) {
    let braces = 0;
    let parens = 0;
    for (const ch of content) {
      if (ch === "{") braces++;
      else if (ch === "}") braces--;
      else if (ch === "(") parens++;
      else if (ch === ")") parens--;
    }
    if (braces !== 0) {
      issues.push({
        line: lines.length,
        severity: "error",
        message: `Unbalanced curly braces (net difference: ${braces > 0 ? "+" : ""}${braces}).`,
        source: "SyntaxCheck",
      });
    }
    if (parens !== 0) {
      issues.push({
        line: lines.length,
        severity: "error",
        message: `Unbalanced parentheses (net difference: ${parens > 0 ? "+" : ""}${parens}).`,
        source: "SyntaxCheck",
      });
    }
  }

  return issues;
}

let cachedModelRuntimePromise: Promise<ModelRuntime> | null = null;
const PI_AGENT_DIR = path.join(os.tmpdir(), "atom-pi-agent");
const PI_AUTH_PATH = path.join(PI_AGENT_DIR, "auth.json");

function getPiModelRuntime(): Promise<ModelRuntime> {
  if (!cachedModelRuntimePromise) {
    cachedModelRuntimePromise = ModelRuntime.create({
      refreshOnCreate: false,
      modelsPath: null,
      authPath: PI_AUTH_PATH,
    });
  }
  return cachedModelRuntimePromise;
}

function buildVirtualWorkspaceTools(
  fileMap: Map<string, VirtualWorkspaceFile>,
  proposedChanges: any[],
  sendEvent: (payload: any) => void,
  readOnly: boolean
): ToolDefinition[] {
  const listFilesTool = defineTool({
    name: "list_files",
    label: "List Files",
    description:
      "List all files and directories in the user's IDE workspace with paths, character counts, and line counts.",
    promptSnippet: "List files and folders in the virtual IDE workspace",
    parameters: TB.Object({}),
    execute: async () => {
      const items = Array.from(fileMap.values()).map((f) => ({
        path: f.path,
        isFolder: f.isFolder,
        lines: f.isFolder ? 0 : f.content.split("\n").length,
        bytes: f.isFolder ? 0 : f.content.length,
      }));
      const summary = `Listed ${items.length} workspace items`;
      return {
        content: [{ type: "text", text: JSON.stringify({ files: items }) }],
        details: { summary, hasError: false },
      };
    },
  });

  const readFileTool = defineTool({
    name: "read_file",
    label: "Read File",
    description:
      "Read the complete contents of a file in the workspace, returned with line numbers.",
    promptSnippet: "Read complete line-numbered contents of a workspace file",
    parameters: TB.Object({
      path: TB.String({
        description:
          "Full workspace path of the file, e.g. '/src/app.js' or '/index.html'.",
      }),
    }),
    execute: async (_toolCallId, params) => {
      const raw = String(params.path || "");
      const targetPath = raw.startsWith("/") ? raw : `/${raw}`;
      const target = fileMap.get(targetPath);
      if (!target || target.isFolder) {
        const errObj = { error: `File not found: ${targetPath}` };
        return {
          content: [{ type: "text", text: JSON.stringify(errObj) }],
          details: { summary: `File not found: ${targetPath}`, hasError: true },
        };
      }
      const totalLines = target.content.split("\n").length;
      const numbered = target.content
        .split("\n")
        .map((line, i) => `${i + 1}: ${line}`)
        .join("\n");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              path: target.path,
              content: numbered,
              totalLines,
            }),
          },
        ],
        details: {
          summary: `Read ${target.path} (${totalLines} lines)`,
          hasError: false,
        },
      };
    },
  });

  const searchWorkspaceTool = defineTool({
    name: "search_workspace",
    label: "Search Workspace",
    description:
      "Search across all text files in the workspace for a substring or regular expression.",
    promptSnippet: "Search symbols or text across all workspace files",
    parameters: TB.Object({
      query: TB.String({
        description: "Text or regex pattern to search for.",
      }),
      isRegex: TB.Optional(
        TB.Boolean({
          description:
            "Whether to interpret query as a regular expression. Defaults to false.",
        })
      ),
    }),
    execute: async (_toolCallId, params) => {
      const query = String(params.query || "");
      const isRegex = Boolean(params.isRegex);
      const matches: Array<{ path: string; line: number; text: string }> = [];
      let regex: RegExp | null = null;
      if (isRegex) {
        try {
          regex = new RegExp(query, "i");
        } catch {
          regex = null;
        }
      }
      for (const f of fileMap.values()) {
        if (f.isFolder) continue;
        const lines = f.content.split("\n");
        lines.forEach((lineText, idx) => {
          const hit = regex
            ? regex.test(lineText)
            : lineText.toLowerCase().includes(query.toLowerCase());
          if (hit && matches.length < 40) {
            matches.push({
              path: f.path,
              line: idx + 1,
              text: lineText.trim().slice(0, 140),
            });
          }
        });
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              query,
              matchCount: matches.length,
              matches,
            }),
          },
        ],
        details: {
          summary: `Found ${matches.length} matches for "${query}"`,
          hasError: false,
        },
      };
    },
  });

  if (readOnly) {
    return [listFilesTool, readFileTool, searchWorkspaceTool];
  }

  const proposeFileEditTool = defineTool({
    name: "propose_file_edit",
    label: "Propose File Edit",
    description:
      "Create a new file or update an existing file in the workspace. Always provide the complete, production-ready file content (never truncate with placeholders). The user can review diffs and apply changes.",
    promptSnippet: "Create or update a file in the workspace with full content",
    parameters: TB.Object({
      path: TB.String({
        description:
          "Full workspace path starting with '/', e.g. '/src/app.js' or '/components/Card.js'.",
      }),
      content: TB.String({
        description: "The complete updated or new file content.",
      }),
      summary: TB.String({
        description:
          "Brief 1-sentence summary of what was added or changed in this file.",
      }),
    }),
    execute: async (_toolCallId, params) => {
      const rawPath = String(params.path || "");
      const normPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
      const newContent = String(params.content ?? "");
      const summary = String(params.summary || `Updated ${normPath}`);
      const existing = fileMap.get(normPath);
      const action = existing && !existing.isFolder ? "update" : "create";
      const oldContent = existing && !existing.isFolder ? existing.content : "";

      fileMap.set(normPath, {
        path: normPath,
        name: normPath.split("/").pop() || normPath,
        content: newContent,
        isFolder: false,
      });

      const changeObj = {
        id: `chg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        action,
        path: normPath,
        oldContent,
        newContent,
        summary,
        status: "pending",
      };

      const existingChangeIdx = proposedChanges.findIndex(
        (c) => c.path === normPath
      );
      if (existingChangeIdx !== -1) {
        changeObj.oldContent = proposedChanges[existingChangeIdx].oldContent;
        changeObj.action = proposedChanges[existingChangeIdx].action;
        proposedChanges[existingChangeIdx] = changeObj;
      } else {
        proposedChanges.push(changeObj);
      }

      sendEvent({ type: "file_change", change: changeObj });

      const lineCount = newContent.split("\n").length;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              success: true,
              action,
              path: normPath,
              lines: lineCount,
            }),
          },
        ],
        details: {
          summary: `${action === "create" ? "Created" : "Edited"} ${normPath}: ${summary}`,
          hasError: false,
        },
      };
    },
  });

  const deleteFileTool = defineTool({
    name: "delete_file",
    label: "Delete File",
    description: "Propose deleting a file from the workspace.",
    promptSnippet: "Propose removing a file from the workspace",
    parameters: TB.Object({
      path: TB.String({
        description: "Full workspace path of the file to delete.",
      }),
      reason: TB.String({
        description: "Why the file should be deleted.",
      }),
    }),
    execute: async (_toolCallId, params) => {
      const rawPath = String(params.path || "");
      const normPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
      const reason = String(params.reason || "Removed unused file");
      const existing = fileMap.get(normPath);
      if (!existing) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: `File does not exist: ${normPath}`,
              }),
            },
          ],
          details: {
            summary: `Could not delete missing file ${normPath}`,
            hasError: true,
          },
        };
      }
      fileMap.delete(normPath);
      const changeObj = {
        id: `chg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        action: "delete",
        path: normPath,
        oldContent: existing.content,
        newContent: "",
        summary: reason,
        status: "pending",
      };
      proposedChanges.push(changeObj);
      sendEvent({ type: "file_change", change: changeObj });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ success: true, path: normPath }),
          },
        ],
        details: {
          summary: `Proposed deletion of ${normPath}`,
          hasError: false,
        },
      };
    },
  });

  const runLintCheckTool = defineTool({
    name: "run_lint_check",
    label: "Lint Check",
    description:
      "Run static syntax and linter diagnostics on a specific file or across the entire workspace (reflecting any proposed edits made so far).",
    promptSnippet: "Run static syntax and linter checks on workspace files",
    parameters: TB.Object({
      path: TB.Optional(
        TB.String({
          description:
            "Optional file path to lint. If omitted, lints all text files in the workspace.",
        })
      ),
    }),
    execute: async (_toolCallId, params) => {
      const rawPath = params.path ? String(params.path) : null;
      const targetPath = rawPath
        ? rawPath.startsWith("/")
          ? rawPath
          : `/${rawPath}`
        : null;
      const allIssues: Array<{
        path: string;
        line: number;
        severity: string;
        message: string;
        source: string;
      }> = [];

      if (targetPath) {
        const f = fileMap.get(targetPath);
        if (!f || f.isFolder) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: `File not found: ${targetPath}` }),
              },
            ],
            details: {
              summary: `Lint failed: ${targetPath} not found`,
              hasError: true,
            },
          };
        }
        const fileIssues = runStaticLintOnFile(f.name, f.content);
        fileIssues.forEach((iss) => allIssues.push({ path: f.path, ...iss }));
      } else {
        for (const f of fileMap.values()) {
          if (f.isFolder || f.name.endsWith(".bin")) continue;
          const fileIssues = runStaticLintOnFile(f.name, f.content);
          fileIssues.forEach((iss) => allIssues.push({ path: f.path, ...iss }));
        }
      }

      const summary =
        allIssues.length === 0
          ? `Lint passed with 0 issues${targetPath ? ` (${targetPath})` : ""}`
          : `Lint found ${allIssues.length} issue(s)${targetPath ? ` in ${targetPath}` : ""}`;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              totalIssues: allIssues.length,
              issues: allIssues,
            }),
          },
        ],
        details: { summary, hasError: false },
      };
    },
  });

  return [
    listFilesTool,
    readFileTool,
    searchWorkspaceTool,
    proposeFileEditTool,
    deleteFileTool,
    runLintCheckTool,
  ];
}

// Streaming AI Coding Agent endpoint powered by @earendil-works/pi-coding-agent (SSE)
app.post("/api/copilot/agent", async (req, res) => {
  const {
    messages = [],
    workspaceFiles = [],
    activeFilePath,
    codeSelection,
    diagnostics = [],
    thinkingDepth = "HIGH",
    mode = "agent",
  } = req.body;

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  let clientClosed = false;
  const sendEvent = (payload: any) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  let session: AgentSession | null = null;
  let unsubscribe: (() => void) | null = null;

  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
      if (session) {
        session.abort().catch(() => {});
      }
    }
  };
  res.on("close", onClose);

  try {
    const apiKey = getApiKey();
    if (!apiKey) {
      throw new Error(
        "GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets."
      );
    }

    const modelRuntime = await getPiModelRuntime();
    await modelRuntime.setRuntimeApiKey("google", apiKey);

    const baseModel = modelRuntime.getModel("google", MODEL_ID);
    if (!baseModel) {
      throw new Error(`Model "${MODEL_ID}" is unavailable in Pi ModelRuntime.`);
    }

    const model = {
      ...baseModel,
      headers: {
        ...baseModel.headers,
        "User-Agent": "aistudio-build",
      },
    };

    const thinkingLevel = resolvePiThinkingLevel(thinkingDepth);

    // Clone workspace into a mutable map for this Pi agent run
    const fileMap = new Map<string, VirtualWorkspaceFile>();
    for (const f of workspaceFiles as VirtualWorkspaceFile[]) {
      if (f && f.path) {
        fileMap.set(f.path, {
          path: f.path,
          name: f.name || f.path.split("/").pop() || f.path,
          content: f.content || "",
          isFolder: !!f.isFolder,
        });
      }
    }

    const activeFile = activeFilePath ? fileMap.get(activeFilePath) : undefined;
    const fileListSummary = Array.from(fileMap.values())
      .map((f) =>
        f.isFolder
          ? `[DIR]  ${f.path}`
          : `[FILE] ${f.path} (${f.content.split("\n").length} lines)`
      )
      .join("\n");

    const diagnosticsSummary =
      diagnostics.length > 0
        ? diagnostics
            .map(
              (d: any) =>
                `- Line ${d.line} (${d.severity}, ${d.source}): ${d.message}`
            )
            .join("\n")
        : "None";

    const contextHeader = [
      `## Active IDE Context`,
      `- Active File: ${activeFile ? activeFile.path : "None"}`,
      `- Workspace Tree:\n${fileListSummary || "(empty)"}`,
      `- Active File Diagnostics:\n${diagnosticsSummary}`,
      activeFile && !activeFile.isFolder
        ? `- Active File Content (${activeFile.path}):\n\`\`\`\n${activeFile.content}\n\`\`\``
        : "",
      codeSelection
        ? `- User Selected Code Snippet:\n\`\`\`\n${codeSelection}\n\`\`\``
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const isAskMode = mode === "ask";
    const systemPromptText = isAskMode
      ? "You are the AI Coding Assistant (Pi Coding Agent engine) inside Atom IDE in Ask Mode. " +
        "Answer questions clearly, concisely, and accurately using Markdown with language-tagged fenced code blocks. " +
        "You may inspect files using read-only workspace tools (`list_files`, `read_file`, `search_workspace`), and reference exact file paths and symbols from the user's workspace.\n\n" +
        contextHeader
      : "You are the autonomous AI Coding Agent powered by Pi Coding Agent inside Atom IDE. " +
        "Your goal is to help the user build features, fix bugs, refactor code, and inspect their project across one or multiple files in the virtual IDE workspace.\n\n" +
        "Guidelines:\n" +
        "1. Inspect relevant files first using `read_file` or `search_workspace` before making assumptions about files you haven't seen.\n" +
        "2. When modifying or creating code, call `propose_file_edit` with the COMPLETE, clean, working file content (never omit sections or leave `// ... existing code` placeholders).\n" +
        "3. Keep related files consistent (e.g., if updating HTML, check CSS/JS imports and IDs; if creating a module, update callers).\n" +
        "4. After proposing edits, call `run_lint_check` to verify there are no syntax, JSON, HTML, Python, or JS lint issues—and fix any issues you find.\n" +
        "5. Once finished, summarize concisely what you inspected, what files you changed, and any important notes.\n\n" +
        contextHeader;

    const proposedChanges: any[] = [];
    const customTools = buildVirtualWorkspaceTools(
      fileMap,
      proposedChanges,
      sendEvent,
      isAskMode
    );

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
      retry: {
        enabled: true,
        maxRetries: 2,
        baseDelayMs: 600,
        maxAgentDelayMs: 4000,
        provider: { maxRetries: 1, maxRetryDelayMs: 2500 },
      },
    });

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: PI_AGENT_DIR,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPromptOverride: () => systemPromptText,
      extensionFactories: [
        (pi) => {
          pi.on("before_provider_headers", (event) => {
            event.headers["User-Agent"] = "aistudio-build";
          });
        },
      ],
    });
    await resourceLoader.reload();

    const sessionManager = SessionManager.inMemory();
    const historyMessages = (Array.isArray(messages) ? messages : [])
      .slice(0, -1)
      .filter((m: any) => m && m.id !== "welcome" && m.content);

    for (const m of historyMessages) {
      if (m.role === "assistant") {
        sessionManager.appendMessage({
          role: "assistant",
          content: [{ type: "text", text: String(m.content || "") }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        });
      } else if (m.role === "user") {
        sessionManager.appendMessage({
          role: "user",
          content: String(m.content || ""),
          timestamp: Date.now(),
        });
      }
    }

    const created = await createAgentSession({
      cwd: process.cwd(),
      agentDir: PI_AGENT_DIR,
      modelRuntime,
      model,
      thinkingLevel,
      noTools: "builtin",
      customTools,
      resourceLoader,
      sessionManager,
      settingsManager,
    });
    session = created.session;

    let stepCount = 0;
    let streamedText = "";

    sendEvent({
      type: "status",
      message: isAskMode
        ? "Pi Agent: streaming response..."
        : "Pi Agent: analyzing workspace...",
    });

    unsubscribe = session.subscribe((event) => {
      if (clientClosed) return;

      if (event.type === "turn_start") {
        stepCount++;
        if (stepCount > 1) {
          sendEvent({
            type: "status",
            message: `Pi Agent step ${stepCount}...`,
          });
        }
      } else if (event.type === "message_update") {
        const sub = event.assistantMessageEvent;
        if (sub.type === "thinking_start") {
          sendEvent({
            type: "status",
            message: "Pi Agent reasoning...",
          });
        } else if (sub.type === "text_delta" && sub.delta) {
          streamedText += sub.delta;
          sendEvent({ type: "text_delta", text: sub.delta });
        }
      } else if (event.type === "tool_execution_start") {
        sendEvent({
          type: "tool_call",
          id: event.toolCallId,
          name: event.toolName,
          args: (event.args || {}) as Record<string, any>,
        });
      } else if (event.type === "tool_execution_end") {
        const details = (event.result as any)?.details;
        const summary =
          details?.summary ||
          (event.isError
            ? `Error in ${event.toolName}`
            : `Completed ${event.toolName}`);
        const status = event.isError || details?.hasError ? "error" : "done";
        sendEvent({
          type: "tool_result",
          id: event.toolCallId,
          name: event.toolName,
          summary,
          status,
        });
      } else if (event.type === "auto_retry_start") {
        sendEvent({
          type: "status",
          message: `Retrying (${event.attempt}/${event.maxAttempts})...`,
        });
      }
    });

    const latestUserPrompt = String(
      messages[messages.length - 1]?.content || ""
    );

    await session.prompt(latestUserPrompt, {
      expandPromptTemplates: false,
      source: "rpc",
    });
    await session.waitForIdle();

    if (clientClosed) {
      return;
    }

    const lastAssistant = [...session.messages]
      .reverse()
      .find((m) => m.role === "assistant") as any;

    if (lastAssistant?.stopReason === "error" && lastAssistant?.errorMessage) {
      const formatted = formatGeminiError(new Error(lastAssistant.errorMessage));
      sendEvent({ type: "error", error: formatted.message });
      return res.end();
    }

    const finalText =
      streamedText || session.getLastAssistantText() || "Done.";
    sendEvent({ type: "done", text: finalText, changes: proposedChanges });
    res.end();
  } catch (err: any) {
    if (!clientClosed) {
      console.error("Pi Agent API Error:", err);
      const formatted = formatGeminiError(err);
      sendEvent({ type: "error", error: formatted.message });
      res.end();
    }
  } finally {
    res.off("close", onClose);
    if (unsubscribe) unsubscribe();
    if (session) session.dispose();
    if (!res.writableEnded) res.end();
  }
});

// REST endpoints for the AI Copilot features (legacy chat & autofix)
app.post("/api/copilot/chat", async (req, res) => {
  const { messages, currentFile, codeSelection } = req.body;

  try {
    const ai = getGeminiClient();
    const systemInstruction =
      "You are the built-in AI Copilot backend for the Atom IDE clone. " +
      "Help the user edit, write, optimize, or review their code in a constructive, professional programmer style. " +
      "Keep responses crisp and return formatted Markdown with proper code block language syntaxes (like javascript, html, typescript, etc.). " +
      "Always take into account the current file name: " +
      (currentFile?.name || "none") +
      (currentFile ? " and its contents:\n```\n" + currentFile.content + "\n```\n" : "") +
      (codeSelection ? " The user has highlighted this specific code block or selection:\n```\n" + codeSelection + "\n```" : "");

    const contents = messages.map((m: any) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_ID,
        contents,
        config: {
          systemInstruction,
        },
      })
    );

    res.json({ text: response.text });
  } catch (err: any) {
    console.error("Gemini API Error:", err);
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post("/api/copilot/autofix", async (req, res) => {
  const { fileName, fileContent, errorDetails } = req.body;

  try {
    const ai = getGeminiClient();
    const prompt = `Fix the errors/issues described here: "${errorDetails}". 
    Below are the contents of the file named "${fileName}":
    \`\`\`
    ${fileContent}
    \`\`\`
    Analyze and output a JSON response containing the properties 'fixedCode' (the complete updated file) and 'explanation'.`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_ID,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fixedCode: {
                type: Type.STRING,
                description: "The updated, bug-free entire code of the file.",
              },
              explanation: {
                type: Type.STRING,
                description: "A summary explaining what changes were made and why.",
              },
            },
            required: ["fixedCode", "explanation"],
          },
        },
      })
    );

    try {
      const resultObj = JSON.parse(response.text || "{}");
      res.json(resultObj);
    } catch {
      res.status(500).json({
        error: "Failed to parse structured JSON fix from model.",
      });
    }
  } catch (err: any) {
    console.error("Autofix Error:", err);
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

// ==========================================
// GitHub OAuth & Proxy Endpoints Group
// ==========================================

// Helper to construct GitHub API headers
function getGitHubHeaders(token: string) {
  return {
    "Authorization": `Bearer ${token}`,
    "User-Agent": "Atom-IDE-Clone",
    "Accept": "application/vnd.github.v3+json",
    "Content-Type": "application/json"
  };
}

// 1. Get OAuth login URL or check configuration status
app.get("/api/auth/github/url", (req, res) => {
  const clientId = process.env.GITHUB_CLIENT_ID;
  const isConfigured = !!clientId && !!process.env.GITHUB_CLIENT_SECRET;

  const protocol = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers.host || "localhost:3000";
  const defaultAppUrl = `${protocol}://${host}`;
  const appUrl = (process.env.APP_URL || defaultAppUrl).replace(/\/$/, "");
  const redirectUri = `${appUrl}/auth/github/callback`;

  if (!isConfigured) {
    return res.json({
      configured: false,
      url: `/auth/github/callback?code=demo_auth_code_98765`,
      redirectUri: redirectUri
    });
  }

  const state = Math.random().toString(36).substring(2, 15);
  const params = new URLSearchParams({
    client_id: clientId!,
    redirect_uri: redirectUri,
    scope: "repo,gist,read:user",
    state: state
  });

  res.json({
    configured: true,
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    redirectUri: redirectUri
  });
});

// 2. OAuth Redirect Callback Handler (with Demo connection safe fallback)
app.get(["/auth/github/callback", "/auth/github/callback/"], async (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.status(400).send("No Auth Code received");
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const isConfigured = !!clientId && !!clientSecret;

  let accessToken = "";
  let errorMsg = "";

  if (!isConfigured || code === "demo_auth_code_98765") {
    accessToken = "demo_mode_github_token_atom_999";
  } else {
    try {
      const response = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code: code
        })
      });

      if (!response.ok) {
        throw new Error(`GitHub token exchange status code: ${response.status}`);
      }

      const body = await response.json() as any;
      if (body.error) {
        throw new Error(`GitHub OAuth error response: ${body.error_description || body.error}`);
      }

      accessToken = body.access_token;
    } catch (err: any) {
      console.error("Error exchanging GitHub auth code:", err);
      errorMsg = err.message || "OAuth exchange failed";
    }
  }

  if (errorMsg) {
    return res.send(`
      <html>
        <body style="font-family: system-ui, sans-serif; background: #1a1e24; color: #f43f5e; padding: 40px; text-align: center;">
          <div style="max-width: 480px; margin: 0 auto; background: #22272e; padding: 30px; border-radius: 8px; border: 1px solid #ff7b72; box-shadow: 0 4px 12px rgba(0,0,0,0.5);">
            <h2 style="margin-top:0;">⚠️ GitHub Connection Error</h2>
            <p style="color: #adbac7; line-height: 1.5; font-size: 14px;">${errorMsg}</p>
            <p style="color: #768390; font-size: 11px;">Make sure your Client ID and Client Secret match your GitHub Developer App configuration.</p>
            <button onclick="window.close()" style="background: #ff7b72; color: #1a1e24; border: none; padding: 10px 20px; border-radius: 4px; font-weight: bold; cursor: pointer; margin-top: 15px;">
              Close Window
            </button>
          </div>
        </body>
      </html>
    `);
  }

  res.send(`
    <html>
      <body style="font-family: system-ui, sans-serif; background: #1a1e24; color: #57ab5a; padding: 40px; text-align: center;">
        <div style="max-width: 480px; margin: 0 auto; background: #22272e; padding: 30px; border-radius: 8px; border: 1px solid #347d39; box-shadow: 0 4px 12px rgba(0,0,0,0.5);">
          <div style="font-size: 40px; margin-bottom: 10px;">🐙</div>
          <h2 style="margin-top:0; color: #57ab5a;">⚛️ GitHub Profile Connected</h2>
          <p style="color: #adbac7; line-height: 1.5; font-size: 14px;">Atom IDE clone successfully synchronized. Preparing your workspace views...</p>
          <script>
            if (window.opener) {
              window.opener.postMessage({ 
                type: 'OAUTH_AUTH_SUCCESS', 
                token: '${accessToken}',
                isDemo: ${accessToken.startsWith("demo_mode_")}
              }, '*');
              window.close();
            } else {
              window.location.href = '/';
            }
          </script>
          <p style="color: #768390; font-size: 11px; margin-top: 20px;">You can safely close this window if it does not close automatically.</p>
        </div>
      </body>
    </html>
  `);
});

// 3. User profile details proxy API
app.get("/api/github/user", async (req, res) => {
  const token = (req.headers["x-github-token"] as string) || "";
  if (!token) {
    return res.status(401).json({ error: "Missing GitHub access token" });
  }

  if (token.startsWith("demo_mode_")) {
    return res.json({
      login: "OctocatHacker",
      id: 583234,
      avatar_url: "https://github.githubassets.com/images/modules/logos_page/Octocat.png",
      html_url: "https://github.com/github/octocat",
      name: "Atom Sandbox User",
      company: "Atom Project",
      location: "San Francisco, CA",
      bio: "Crafting beautiful source editors for the web.",
      public_repos: 18,
      followers: 4122
    });
  }

  try {
    const response = await fetch("https://api.github.com/user", {
      headers: getGitHubHeaders(token)
    });

    if (!response.ok) {
      return res.status(response.status).json({ error: `GitHub API error: ${response.statusText}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (err: any) {
    console.error("User proxy error:", err);
    res.status(500).json({ error: err.message || "Failed to fetch user profile" });
  }
});

// 4. Repositories list proxy API
app.get("/api/github/repos", async (req, res) => {
  const token = (req.headers["x-github-token"] as string) || "";
  if (!token) {
    return res.status(401).json({ error: "Missing GitHub access token" });
  }

  if (token.startsWith("demo_mode_")) {
    return res.json([
      { id: 101, name: "quantum-gravity-synthesizer", full_name: "OctocatHacker/quantum-gravity-synthesizer", description: "The central flux gravity vector module in classic ES6.", html_url: "https://github.com", updated_at: new Date().toISOString() },
      { id: 102, name: "atom-ide-clones", full_name: "OctocatHacker/atom-ide-clones", description: "Breathtaking source codes mirroring beautiful traditional desktop editors.", html_url: "https://github.com", updated_at: new Date().toISOString() },
      { id: 103, name: "react-sandbox-engine", full_name: "OctocatHacker/react-sandbox-engine", description: "Fast node development proxy running on sandboxed Cloud Run containers.", html_url: "https://github.com", updated_at: new Date().toISOString() }
    ]);
  }

  try {
    const response = await fetch("https://api.github.com/user/repos?per_page=100&sort=updated", {
      headers: getGitHubHeaders(token)
    });

    if (!response.ok) {
      return res.status(response.status).json({ error: `GitHub API error: ${response.statusText}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (err: any) {
    console.error("Repos proxy error:", err);
    res.status(500).json({ error: err.message || "Failed to fetch repositories" });
  }
});

// 5. Gists creation proxy API
app.post("/api/github/gists", async (req, res) => {
  const token = (req.headers["x-github-token"] as string) || "";
  if (!token) {
    return res.status(401).json({ error: "Missing GitHub access token" });
  }

  const { description, files, isPublic } = req.body;

  if (token.startsWith("demo_mode_")) {
    const fileNames = Object.keys(files || {});
    return res.json({
      html_url: "https://gist.github.com/mock-gist-url-sandbox",
      id: "mock-gist-id-xyz",
      description: description || "Gist published from Atom IDE",
      public: isPublic !== false,
      files: Object.fromEntries(fileNames.map(name => [name, { filename: name, raw_url: "https://gist.githubusercontent.com/mock" }])),
      demo: true
    });
  }

  try {
    const response = await fetch("https://api.github.com/gists", {
      method: "POST",
      headers: getGitHubHeaders(token),
      body: JSON.stringify({
        description: description || "Gist published from Atom IDE Clone",
        public: isPublic !== false,
        files: files
      })
    });

    if (!response.ok) {
      const errMsg = await response.text();
      return res.status(response.status).json({ error: `GitHub API error: ${errMsg || response.statusText}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (err: any) {
    console.error("Gist proxy error:", err);
    res.status(500).json({ error: err.message || "Failed to publish gist" });
  }
});

// 6. Push code to Repository proxy API (Commit Simulation)
app.post("/api/github/push", async (req, res) => {
  const token = (req.headers["x-github-token"] as string) || "";
  if (!token) {
    return res.status(401).json({ error: "Missing GitHub access token" });
  }

  const { repo, path, content, message, branch } = req.body;
  if (!repo || !path || content === undefined) {
    return res.status(400).json({ error: "Missing required push parameters (repo, path, content)" });
  }

  if (token.startsWith("demo_mode_")) {
    return res.json({
      success: true,
      commit: {
        sha: "cf83bc91a472b5368a15a81ca030d95681ca030d",
        html_url: `https://github.com/${repo}/commit/mock-commit-sha`,
        message: message || "Atom Web IDE push"
      },
      content: {
        name: path.split("/").pop(),
        path: path,
        html_url: `https://github.com/${repo}/blob/${branch || "main"}/${path}`
      },
      demo: true
    });
  }

  try {
    const [owner, name] = repo.split("/");
    const headers = getGitHubHeaders(token);
    
    // Check if file exists to get existing SHA (otherwise update operation fails on GitHub)
    const cleanPath = path.replace(/^\//, "");
    const checkUrl = `https://api.github.com/repos/${owner}/${name}/contents/${cleanPath}?ref=${branch || "main"}`;
    let sha: string | undefined;

    try {
      const checkRes = await fetch(checkUrl, { headers });
      if (checkRes.ok) {
        const checkData = await checkRes.json() as any;
        if (checkData && checkData.sha) {
          sha = checkData.sha;
        }
      }
    } catch (_) {
      // File doesn't exist yet, safe to proceed without sha
    }

    // Base64 encode file content
    const base64Content = Buffer.from(content).toString("base64");
    
    const requestBody: any = {
      message: message || `Updated ${cleanPath} via Atom Web IDE`,
      content: base64Content,
      branch: branch || "main"
    };

    if (sha) {
      requestBody.sha = sha;
    }

    const putUrl = `https://api.github.com/repos/${owner}/${name}/contents/${cleanPath}`;
    const putRes = await fetch(putUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify(requestBody)
    });

    if (!putRes.ok) {
      const errorText = await putRes.text();
      return res.status(putRes.status).json({ error: `GitHub API error during push: ${errorText || putRes.statusText}` });
    }

    const data = await putRes.json() as any;
    res.json({
      success: true,
      commit: data.commit,
      content: data.content
    });
  } catch (err: any) {
    console.error("Push proxy error:", err);
    res.status(500).json({ error: err.message || "Failed to commit and push file to GitHub" });
  }
});

const server = http.createServer(app);

// WebSocket real-time presence, state synchronization & chats
interface ClientState {
  id: string;
  name: string;
  color: string;
  filePath: string | null;
  cursor: { line: number; col: number } | null;
}

const clientConnections = new Map<WebSocket, ClientState>();

const wss = new WebSocketServer({ noServer: true });

// Setup manual HTTP server upgrade to route WebSocket handshake cleanly through standard port 3000
server.on("upgrade", (request, socket, head) => {
  const pathname = new URL(request.url || "", `http://${request.headers.host}`).pathname;
  if (pathname === "/ws") {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  } else {
    socket.destroy();
  }
});

// Broadcast changes
function broadcast(msg: any, excludeWs?: WebSocket) {
  const json = JSON.stringify(msg);
  for (const client of clientConnections.keys()) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(json);
    }
  }
}

// Connection workflow
wss.on("connection", (ws: WebSocket) => {
  const clientId = Math.random().toString(36).substring(2, 9);
  
  // Standard list of fun programmer pseudonyms to assign connecting clients
  const pseudonyms = [
    "AdaLovelace", "GraceHopper", "LinusTorvalds", "TimBernersLee",
    "AlanTuring", "MargaretHamilton", "GuidoVanRossum", "SatoshiNakamoto",
    "DennisRitchie", "BjarneStroustrup", "KatherineJohnson", "JohnVonNeumann"
  ];
  const chosenName = pseudonyms[Math.floor(Math.random() * pseudonyms.length)] + `_${clientId}`;
  
  const niceColors = [
    "#ff5f56", "#ffbd2e", "#27c93f", "#61afef", "#c678dd", 
    "#e5c07b", "#e06c75", "#56b6c2", "#98c379", "#f9826c"
  ];
  const chosenColor = niceColors[Math.floor(Math.random() * niceColors.length)];

  const clientState: ClientState = {
    id: clientId,
    name: chosenName,
    color: chosenColor,
    filePath: null,
    cursor: null
  };

  clientConnections.set(ws, clientState);

  // Send init payload for state reconciliation
  ws.send(JSON.stringify({
    type: "init",
    payload: {
      userId: clientId,
      users: Array.from(clientConnections.values())
    }
  }));

  // Broadcast presence join trigger
  broadcast({
    type: "user:join",
    payload: clientState
  }, ws);

  ws.on("message", (message) => {
    try {
      const data = JSON.parse(message.toString());
      
      switch (data.type) {
        case "user:update": {
          const state = clientConnections.get(ws);
          if (state) {
            Object.assign(state, data.payload);
            broadcast({
              type: "user:update",
              payload: state
            });
          }
          break;
        }
        case "file:change": {
          broadcast({
            type: "file:change",
            payload: {
              filePath: data.payload.filePath,
              content: data.payload.content,
              senderId: clientId
            }
          }, ws);
          break;
        }
        case "chat:message": {
          broadcast({
            type: "chat:message",
            payload: {
              sender: clientState.name,
              color: clientState.color,
              text: data.payload.text,
              timestamp: new Date().toISOString()
            }
          });
          break;
        }
      }
    } catch (err) {
      console.error("Failed to parse incoming websocket action:", err);
    }
  });

  ws.on("close", () => {
    clientConnections.delete(ws);
    broadcast({
      type: "user:leave",
      payload: { id: clientId }
    });
  });
});

// Setup Vite Dev Server / Static Ingress
async function start() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    console.log("Vite dev middleware mounted.");
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
    console.log("Serving production build from dist.");
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Atom Server listening at http://0.0.0.0:${PORT}`);
  });
}

start();
