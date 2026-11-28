import React, { useState, useRef, useEffect, useMemo } from "react";
import Prism from "prismjs";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-javascript";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-python";
import "prismjs/components/prism-markup";
import "prismjs/components/prism-css";
import "prismjs/components/prism-json";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-markdown";
import {
  Sparkles,
  Bot,
  MessageSquare,
  Send,
  Square,
  Check,
  X,
  RotateCcw,
  FileCode,
  FilePlus,
  FileMinus,
  Search,
  Terminal,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownLeft,
  Wrench,
  AlertTriangle,
  Cpu,
  Eye,
  Trash2,
  Zap,
  AtSign,
  CheckCheck,
  Play,
} from "lucide-react";
import {
  VirtualFile,
  LinterMessage,
  AgentMode,
  ThinkingDepth,
  AgentToolStep,
  AgentFileChange,
  AgentMessage,
} from "../types";

interface AgentCopilotProps {
  files: VirtualFile[];
  activeFile: VirtualFile | null;
  selectedCodeSegment: string;
  diagnostics: LinterMessage[];
  messages: AgentMessage[];
  setMessages: React.Dispatch<React.SetStateAction<AgentMessage[]>>;
  onApplyFileChange: (change: AgentFileChange) => void;
  onRevertFileChange: (change: AgentFileChange) => void;
  onOpenFile: (path: string) => void;
  onInsertAtCursor: (code: string) => void;
  onReplaceActiveFile: (code: string) => void;
  externalTriggerPrompt?: { id: string; prompt: string; mode?: AgentMode } | null;
  onClearExternalTrigger?: () => void;
}

interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
}

// Compute compact line-level diff using LCS (capped for very large files)
function computeLineDiff(oldText: string, newText: string): { lines: DiffLine[]; added: number; removed: number } {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];

  if (a.length === 0) {
    return {
      lines: b.map((text) => ({ type: "add", text })),
      added: b.length,
      removed: 0,
    };
  }
  if (b.length === 0) {
    return {
      lines: a.map((text) => ({ type: "del", text })),
      added: 0,
      removed: a.length,
    };
  }

  // Fallback for huge files to keep UI snappy
  if (a.length * b.length > 90000) {
    const lines: DiffLine[] = [
      ...a.slice(0, 40).map((text) => ({ type: "del" as const, text })),
      ...b.slice(0, 40).map((text) => ({ type: "add" as const, text })),
    ];
    return { lines, added: b.length, removed: a.length };
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: "del", text: a[i] });
      removed++;
      i++;
    } else {
      result.push({ type: "add", text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    result.push({ type: "del", text: a[i++] });
    removed++;
  }
  while (j < n) {
    result.push({ type: "add", text: b[j++] });
    added++;
  }

  return { lines: result, added, removed };
}

function getPrismGrammar(lang: string) {
  const lower = (lang || "").toLowerCase();
  if (["js", "javascript"].includes(lower)) return { grammar: Prism.languages.javascript, name: "javascript" };
  if (["ts", "typescript"].includes(lower)) return { grammar: Prism.languages.typescript, name: "typescript" };
  if (["jsx"].includes(lower)) return { grammar: Prism.languages.jsx || Prism.languages.javascript, name: "jsx" };
  if (["tsx"].includes(lower)) return { grammar: Prism.languages.tsx || Prism.languages.typescript, name: "tsx" };
  if (["py", "python"].includes(lower)) return { grammar: Prism.languages.python, name: "python" };
  if (["html", "xml", "svg", "markup"].includes(lower)) return { grammar: Prism.languages.markup, name: "markup" };
  if (["css"].includes(lower)) return { grammar: Prism.languages.css, name: "css" };
  if (["json"].includes(lower)) return { grammar: Prism.languages.json || Prism.languages.javascript, name: "json" };
  if (["sh", "bash", "shell"].includes(lower)) return { grammar: Prism.languages.bash, name: "bash" };
  if (["md", "markdown"].includes(lower)) return { grammar: Prism.languages.markdown || Prism.languages.markup, name: "markdown" };
  return { grammar: Prism.languages.clike || Prism.languages.markup, name: "clike" };
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 mx-0.5 rounded bg-slate-900/90 text-sky-300 font-mono text-[10.5px] border border-slate-700/60"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

function CodeBlockCard({
  lang,
  code,
  hasActiveFile,
  onInsertAtCursor,
  onReplaceActiveFile,
}: {
  key?: string | number;
  lang: string;
  code: string;
  hasActiveFile: boolean;
  onInsertAtCursor: (code: string) => void;
  onReplaceActiveFile: (code: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const highlighted = useMemo(() => {
    try {
      const { grammar, name } = getPrismGrammar(lang);
      if (grammar) {
        return Prism.highlight(code, grammar, name);
      }
    } catch {
      // ignore
    }
    return code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }, [code, lang]);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-2 rounded-md border border-slate-700/70 bg-[#14171c] overflow-hidden shadow-sm">
      <div className="flex items-center justify-between px-2.5 py-1 bg-[#1b1f26] border-b border-slate-800 text-[10px]">
        <span className="font-mono font-bold uppercase text-slate-400">
          {lang || "code"}
        </span>
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center space-x-1 px-1.5 py-0.5 rounded hover:bg-slate-700/70 text-slate-300 transition cursor-pointer"
            title="Copy code snippet"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          {hasActiveFile && (
            <>
              <button
                type="button"
                onClick={() => onInsertAtCursor(code)}
                className="flex items-center space-x-1 px-1.5 py-0.5 rounded hover:bg-slate-700/70 text-sky-300 transition cursor-pointer"
                title="Insert at cursor in active file"
              >
                <CornerDownLeft className="w-3 h-3" />
                <span>Insert</span>
              </button>
              <button
                type="button"
                onClick={() => onReplaceActiveFile(code)}
                className="flex items-center space-x-1 px-1.5 py-0.5 rounded hover:bg-slate-700/70 text-amber-300 transition cursor-pointer"
                title="Replace active file contents with this snippet"
              >
                <Play className="w-3 h-3" />
                <span>Apply</span>
              </button>
            </>
          )}
        </div>
      </div>
      <pre className="p-2.5 overflow-x-auto text-[11px] font-mono leading-relaxed custom-scrollbar m-0">
        <code dangerouslySetInnerHTML={{ __html: highlighted }} />
      </pre>
    </div>
  );
}

function MarkdownMessageContent({
  content,
  hasActiveFile,
  onInsertAtCursor,
  onReplaceActiveFile,
}: {
  content: string;
  hasActiveFile: boolean;
  onInsertAtCursor: (code: string) => void;
  onReplaceActiveFile: (code: string) => void;
}) {
  // Split into fenced code blocks and prose blocks
  const segments = useMemo(() => {
    const parts: Array<{ type: "text" | "code"; lang?: string; content: string }> = [];
    const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ type: "text", content: content.slice(lastIndex, match.index) });
      }
      parts.push({ type: "code", lang: match[1] || "text", content: match[2].replace(/\n$/, "") });
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < content.length) {
      parts.push({ type: "text", content: content.slice(lastIndex) });
    }
    return parts;
  }, [content]);

  return (
    <div className="space-y-1.5 text-xs leading-relaxed">
      {segments.map((seg, sIdx) => {
        if (seg.type === "code") {
          return (
            <CodeBlockCard
              key={sIdx}
              lang={seg.lang || "text"}
              code={seg.content}
              hasActiveFile={hasActiveFile}
              onInsertAtCursor={onInsertAtCursor}
              onReplaceActiveFile={onReplaceActiveFile}
            />
          );
        }

        const lines = seg.content.split("\n");
        return (
          <div key={sIdx} className="space-y-1">
            {lines.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lIdx} className="h-1" />;
              if (trimmed.startsWith("### ")) {
                return (
                  <h4 key={lIdx} className="font-bold text-white text-xs mt-2 first:mt-0">
                    {renderInlineMarkdown(trimmed.slice(4))}
                  </h4>
                );
              }
              if (trimmed.startsWith("## ")) {
                return (
                  <h3 key={lIdx} className="font-bold text-amber-300 text-[13px] mt-2 first:mt-0">
                    {renderInlineMarkdown(trimmed.slice(3))}
                  </h3>
                );
              }
              if (trimmed.startsWith("# ")) {
                return (
                  <h2 key={lIdx} className="font-bold text-white text-sm mt-2 first:mt-0">
                    {renderInlineMarkdown(trimmed.slice(2))}
                  </h2>
                );
              }
              if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                return (
                  <div key={lIdx} className="flex items-start space-x-1.5 pl-1">
                    <span className="text-amber-400 mt-0.5 select-none">•</span>
                    <span className="flex-1 break-words">{renderInlineMarkdown(trimmed.slice(2))}</span>
                  </div>
                );
              }
              const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
              if (orderedMatch) {
                return (
                  <div key={lIdx} className="flex items-start space-x-1.5 pl-1">
                    <span className="text-sky-400 font-mono text-[11px] font-bold select-none">
                      {orderedMatch[1]}.
                    </span>
                    <span className="flex-1 break-words">{renderInlineMarkdown(orderedMatch[2])}</span>
                  </div>
                );
              }
              return (
                <p key={lIdx} className="break-words">
                  {renderInlineMarkdown(line)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function FileChangeCard({
  change,
  onApply,
  onRevert,
  onReject,
  onOpenFile,
}: {
  key?: string | number;
  change: AgentFileChange;
  onApply: () => void;
  onRevert: () => void;
  onReject: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);

  const diff = useMemo(
    () => computeLineDiff(change.oldContent, change.newContent),
    [change.oldContent, change.newContent]
  );

  // Show only changed hunks with 2 lines of context when expanded
  const visibleDiffLines = useMemo(() => {
    if (diff.lines.length <= 30) return diff.lines.map((l, i) => ({ ...l, idx: i }));
    const keep = new Set<number>();
    diff.lines.forEach((line, idx) => {
      if (line.type !== "same") {
        for (let k = Math.max(0, idx - 2); k <= Math.min(diff.lines.length - 1, idx + 2); k++) {
          keep.add(k);
        }
      }
    });
    const out: Array<DiffLine & { idx: number; gapBefore?: boolean }> = [];
    let lastIdx = -1;
    Array.from(keep)
      .sort((a, b) => a - b)
      .forEach((idx) => {
        out.push({ ...diff.lines[idx], idx, gapBefore: lastIdx !== -1 && idx > lastIdx + 1 });
        lastIdx = idx;
      });
    return out;
  }, [diff.lines]);

  const badgeStyle =
    change.action === "create"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
      : change.action === "delete"
      ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
      : "bg-sky-500/15 text-sky-400 border-sky-500/30";

  const ActionIcon =
    change.action === "create"
      ? FilePlus
      : change.action === "delete"
      ? FileMinus
      : FileCode;

  return (
    <div className="rounded-md border border-slate-700/80 bg-[#171a20] overflow-hidden shadow-sm">
      {/* Header */}
      <div className="flex items-center justify-between px-2.5 py-1.5 bg-[#1e222a] border-b border-slate-800 gap-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center space-x-1.5 min-w-0 text-left cursor-pointer flex-1"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
          <ActionIcon className="w-3.5 h-3.5 text-slate-300 shrink-0" />
          <span className="font-mono text-[11px] font-semibold text-slate-100 truncate">
            {change.path}
          </span>
          <span className={`px-1.5 py-0 rounded text-[9px] font-mono font-bold uppercase border shrink-0 ${badgeStyle}`}>
            {change.action}
          </span>
        </button>

        <div className="flex items-center space-x-1.5 shrink-0 font-mono text-[10px]">
          {diff.added > 0 && <span className="text-emerald-400">+{diff.added}</span>}
          {diff.removed > 0 && <span className="text-rose-400">-{diff.removed}</span>}
          <button
            type="button"
            onClick={() => onOpenFile(change.path)}
            className="p-1 hover:bg-slate-700 rounded text-slate-400 hover:text-white transition cursor-pointer"
            title="Open file in editor"
          >
            <Eye className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Summary + Action Buttons */}
      <div className="px-2.5 py-1.5 bg-[#1a1d24] flex items-center justify-between gap-2 text-[11px] border-b border-slate-800/70">
        <span className="text-slate-400 truncate" title={change.summary}>
          {change.summary}
        </span>

        <div className="flex items-center space-x-1 shrink-0">
          {change.status === "pending" && (
            <>
              <button
                type="button"
                onClick={onApply}
                className="flex items-center space-x-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-[10px] transition cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>Apply</span>
              </button>
              <button
                type="button"
                onClick={onReject}
                className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                title="Dismiss change"
              >
                <X className="w-3 h-3" />
              </button>
            </>
          )}
          {change.status === "applied" && (
            <>
              <span className="flex items-center space-x-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-bold text-[10px]">
                <CheckCheck className="w-3 h-3" />
                <span>Applied</span>
              </span>
              <button
                type="button"
                onClick={onRevert}
                className="flex items-center space-x-1 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] transition cursor-pointer"
                title="Revert this file back to previous contents"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Undo</span>
              </button>
            </>
          )}
          {change.status === "reverted" && (
            <button
              type="button"
              onClick={onApply}
              className="flex items-center space-x-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-400 font-semibold text-[10px] transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Re-apply</span>
            </button>
          )}
          {change.status === "rejected" && (
            <span className="text-[10px] text-slate-500 italic">Dismissed</span>
          )}
        </div>
      </div>

      {/* Diff Viewer */}
      {expanded && change.action !== "delete" && (
        <div className="max-h-48 overflow-y-auto overflow-x-auto bg-[#121419] font-mono text-[10.5px] leading-5 custom-scrollbar">
          {visibleDiffLines.map((line: any) => (
            <React.Fragment key={line.idx}>
              {line.gapBefore && (
                <div className="px-2.5 py-0.5 bg-slate-900/80 text-slate-500 text-[9.5px] border-y border-slate-800/60 select-none">
                  ···
                </div>
              )}
              <div
                className={`px-2.5 whitespace-pre ${
                  line.type === "add"
                    ? "bg-emerald-950/45 text-emerald-300"
                    : line.type === "del"
                    ? "bg-rose-950/45 text-rose-300 line-through decoration-rose-500/40"
                    : "text-slate-400"
                }`}
              >
                <span className="inline-block w-3.5 select-none opacity-70">
                  {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                </span>
                {line.text}
              </div>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AgentCopilot({
  files,
  activeFile,
  selectedCodeSegment,
  diagnostics,
  messages,
  setMessages,
  onApplyFileChange,
  onRevertFileChange,
  onOpenFile,
  onInsertAtCursor,
  onReplaceActiveFile,
  externalTriggerPrompt,
  onClearExternalTrigger,
}: AgentCopilotProps) {
  const [mode, setMode] = useState<AgentMode>("agent");
  const [thinkingDepth, setThinkingDepth] = useState<ThinkingDepth>("HIGH");
  const [autoApply, setAutoApply] = useState<boolean>(false);
  const [input, setInput] = useState<string>("");
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [statusLabel, setStatusLabel] = useState<string>("");
  const [attachedPaths, setAttachedPaths] = useState<string[]>([]);
  const [showFilePicker, setShowFilePicker] = useState<boolean>(false);
  const [expandedStepsMsgId, setExpandedStepsMsgId] = useState<Record<string, boolean>>({});

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Auto-scroll chat to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isRunning, statusLabel]);

  // Handle external prompts (e.g. "AI Fix All" from Diagnostics Bar)
  useEffect(() => {
    if (externalTriggerPrompt) {
      const targetMode = externalTriggerPrompt.mode || "agent";
      setMode(targetMode);
      runAgentPrompt(externalTriggerPrompt.prompt, targetMode);
      onClearExternalTrigger?.();
    }
  }, [externalTriggerPrompt?.id]);

  const stopGeneration = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsRunning(false);
    setStatusLabel("");
  };

  const formatToolName = (name: string) => {
    switch (name) {
      case "list_files":
        return "List Workspace";
      case "read_file":
        return "Read File";
      case "search_workspace":
        return "Search Code";
      case "propose_file_edit":
        return "Edit File";
      case "delete_file":
        return "Delete File";
      case "run_lint_check":
        return "Lint & Verify";
      default:
        return name;
    }
  };

  const runAgentPrompt = async (promptText: string, overrideMode?: AgentMode) => {
    const trimmed = promptText.trim();
    if (!trimmed || isRunning) return;

    const effectiveMode = overrideMode || mode;

    // Include explicitly attached files context in the user prompt if any
    const attachedFilesContent = attachedPaths
      .map((p) => {
        const f = files.find((item) => item.path === p && !item.isFolder);
        return f ? `\n[Referenced File ${f.path}]:\n\`\`\`\n${f.content}\n\`\`\`` : "";
      })
      .filter(Boolean)
      .join("\n");

    const fullUserPrompt = attachedFilesContent ? `${trimmed}\n${attachedFilesContent}` : trimmed;

    const userMsg: AgentMessage = {
      id: `msg_${Date.now()}_u`,
      role: "user",
      content: trimmed,
      mode: effectiveMode,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    const assistantMsgId = `msg_${Date.now()}_a`;
    const initialAssistantMsg: AgentMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: "",
      mode: effectiveMode,
      toolSteps: [],
      changes: [],
      isStreaming: true,
    };

    const historyForApi = [...messages.slice(-8), { role: "user", content: fullUserPrompt }];

    setMessages((prev) => [...prev, userMsg, initialAssistantMsg]);
    setInput("");
    setAttachedPaths([]);
    setIsRunning(true);
    setStatusLabel(effectiveMode === "agent" ? "Starting agent..." : "Thinking...");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/copilot/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          messages: historyForApi.map((m) => ({ role: m.role, content: m.content })),
          workspaceFiles: files.map((f) => ({
            path: f.path,
            name: f.name,
            content: f.isFolder || f.name.endsWith(".bin") ? "" : f.content,
            isFolder: f.isFolder,
          })),
          activeFilePath: activeFile && !activeFile.isFolder ? activeFile.path : null,
          codeSelection: selectedCodeSegment || null,
          diagnostics,
          thinkingDepth,
          mode: effectiveMode,
        }),
      });

      if (!response.ok || !response.body) {
        const errText = await response.text();
        throw new Error(errText || `Server returned ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;

          try {
            const evt = JSON.parse(dataLine.slice(6));

            if (evt.type === "status") {
              setStatusLabel(evt.message || "");
            } else if (evt.type === "tool_call") {
              const newStep: AgentToolStep = {
                id: evt.id,
                name: evt.name,
                args: evt.args,
                status: "running",
              };
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, toolSteps: [...(m.toolSteps || []), newStep] }
                    : m
                )
              );
            } else if (evt.type === "tool_result") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        toolSteps: (m.toolSteps || []).map((st) =>
                          st.id === evt.id
                            ? { ...st, status: evt.status || "done", summary: evt.summary }
                            : st
                        ),
                      }
                    : m
                )
              );
            } else if (evt.type === "file_change") {
              const incomingChange: AgentFileChange = evt.change;
              const shouldAutoApply = autoApply;
              if (shouldAutoApply) {
                incomingChange.status = "applied";
                onApplyFileChange(incomingChange);
              }
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantMsgId) return m;
                  const existingIdx = (m.changes || []).findIndex(
                    (c) => c.path === incomingChange.path
                  );
                  const nextChanges = [...(m.changes || [])];
                  if (existingIdx !== -1) {
                    nextChanges[existingIdx] = {
                      ...incomingChange,
                      oldContent: nextChanges[existingIdx].oldContent,
                      action: nextChanges[existingIdx].action,
                    };
                  } else {
                    nextChanges.push(incomingChange);
                  }
                  return { ...m, changes: nextChanges };
                })
              );
            } else if (evt.type === "text_delta") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: (m.content || "") + (evt.text || "") }
                    : m
                )
              );
            } else if (evt.type === "error") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, error: evt.error, isStreaming: false }
                    : m
                )
              );
            } else if (evt.type === "done") {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        content: m.content || evt.text || "",
                        isStreaming: false,
                      }
                    : m
                )
              );
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: m.content || "_Generation stopped by user._",
                  isStreaming: false,
                }
              : m
          )
        );
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  error: err?.message || "Failed to connect to AI Agent endpoint.",
                  isStreaming: false,
                }
              : m
          )
        );
      }
    } finally {
      setIsRunning(false);
      setStatusLabel("");
      abortRef.current = null;
    }
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    runAgentPrompt(input);
  };

  const updateChangeStatus = (msgId: string, changeId: string, status: AgentFileChange["status"]) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              changes: (m.changes || []).map((c) =>
                c.id === changeId ? { ...c, status } : c
              ),
            }
          : m
      )
    );
  };

  const handleApplyAllInMsg = (msg: AgentMessage) => {
    const pending = (msg.changes || []).filter(
      (c) => c.status === "pending" || c.status === "reverted"
    );
    for (const chg of pending) {
      onApplyFileChange(chg);
      updateChangeStatus(msg.id, chg.id, "applied");
    }
  };

  const workspaceTextFiles = useMemo(
    () => files.filter((f) => !f.isFolder && !f.name.endsWith(".bin")),
    [files]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#1e2229] select-none">
      {/* Top Agent Controls Bar */}
      <div className="px-2.5 py-2 bg-[#1a1d24] border-b border-[#181a1f] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-1.5">
          {/* Mode Switcher */}
          <div className="flex items-center bg-slate-950 p-0.5 rounded-md border border-slate-800">
            <button
              type="button"
              onClick={() => setMode("agent")}
              className={`flex items-center space-x-1 px-2 py-1 rounded text-[10px] font-bold transition cursor-pointer ${
                mode === "agent"
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Autonomous Agent: reads workspace files, proposes multi-file edits, and runs lint checks"
            >
              <Bot className="w-3 h-3" />
              <span>Agent</span>
            </button>
            <button
              type="button"
              onClick={() => setMode("ask")}
              className={`flex items-center space-x-1 px-2 py-1 rounded text-[10px] font-bold transition cursor-pointer ${
                mode === "ask"
                  ? "bg-sky-500/20 text-sky-300 border border-sky-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Ask Mode: fast streaming answers and explanations without editing files"
            >
              <MessageSquare className="w-3 h-3" />
              <span>Ask</span>
            </button>
          </div>

          {/* Reasoning Depth & Clear */}
          <div className="flex items-center space-x-1">
            <div
              className="flex items-center bg-slate-950 rounded border border-slate-800 px-1.5 py-0.5"
              title="Gemini 4 Hydrogen reasoning depth"
            >
              <Cpu className="w-3 h-3 text-indigo-400 mr-1" />
              <select
                value={thinkingDepth}
                onChange={(e) => setThinkingDepth(e.target.value as ThinkingDepth)}
                className="bg-transparent text-[10px] font-mono text-slate-300 outline-none cursor-pointer"
              >
                <option value="LOW" className="bg-slate-900">Fast</option>
                <option value="HIGH" className="bg-slate-900">Balanced</option>
                <option value="XHIGH" className="bg-slate-900">Deep</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() =>
                setMessages([
                  {
                    id: "welcome",
                    role: "assistant",
                    content:
                      "### ⚛️ Pi Coding Agent Ready\n\nI can inspect your entire workspace, search symbols, edit or create multiple files, and run lint checks automatically.\n\nTry asking me to build a feature, refactor a module, or fix diagnostics!",
                  },
                ])
              }
              className="p-1 text-slate-500 hover:text-rose-400 hover:bg-slate-800 rounded transition cursor-pointer"
              title="Clear conversation"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Auto-apply toggle & active model badge */}
        <div className="flex items-center justify-between text-[10px] text-slate-400">
          <label className="flex items-center space-x-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={autoApply}
              onChange={(e) => setAutoApply(e.target.checked)}
              className="accent-emerald-500 rounded cursor-pointer"
            />
            <span>Auto-apply edits</span>
          </label>
          <span className="font-mono text-[9.5px] text-slate-500 bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800">
            pi-coding-agent • gemini-4-hydrogen
          </span>
        </div>
      </div>

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4 custom-scrollbar select-text">
        {messages.map((msg) => {
          const pendingCount = (msg.changes || []).filter(
            (c) => c.status === "pending" || c.status === "reverted"
          ).length;
          const hasSteps = (msg.toolSteps?.length || 0) > 0;
          const stepsExpanded = expandedStepsMsgId[msg.id] ?? (msg.isStreaming ? true : false);

          return (
            <div
              key={msg.id}
              className={`flex flex-col space-y-1.5 ${
                msg.role === "user" ? "items-end" : "items-start"
              }`}
            >
              <div className="flex items-center space-x-2 text-[10px] text-slate-500 font-mono">
                <span>{msg.role === "user" ? "YOU" : "PI AGENT"}</span>
                {msg.mode && (
                  <span className="px-1 py-0 rounded bg-slate-800/80 text-slate-400 text-[9px] uppercase">
                    {msg.mode}
                  </span>
                )}
                {msg.timestamp && <span>{msg.timestamp}</span>}
              </div>

              <div
                className={`w-full rounded-lg p-3 shadow-sm ${
                  msg.role === "user"
                    ? "bg-blue-600/90 text-white max-w-[92%]"
                    : "bg-[#252932] text-slate-200 border border-slate-800"
                }`}
              >
                {/* Collapsible Agent Tool Execution Trace */}
                {msg.role === "assistant" && hasSteps && (
                  <div className="mb-2.5 rounded border border-slate-700/60 bg-[#1a1d24] overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedStepsMsgId((prev) => ({
                          ...prev,
                          [msg.id]: !stepsExpanded,
                        }))
                      }
                      className="w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] font-mono text-slate-300 hover:bg-slate-800/60 transition cursor-pointer"
                    >
                      <div className="flex items-center space-x-1.5">
                        <Wrench className="w-3 h-3 text-amber-400" />
                        <span className="font-bold">
                          Agent Actions ({msg.toolSteps!.length})
                        </span>
                      </div>
                      {stepsExpanded ? (
                        <ChevronDown className="w-3 h-3 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-3 h-3 text-slate-400" />
                      )}
                    </button>

                    {stepsExpanded && (
                      <div className="px-2.5 py-1.5 border-t border-slate-800 space-y-1 bg-[#14171c]">
                        {msg.toolSteps!.map((step) => (
                          <div
                            key={step.id}
                            className="flex items-start space-x-2 text-[10.5px] font-mono"
                          >
                            {step.status === "running" ? (
                              <span className="w-2.5 h-2.5 mt-1 rounded-full border-2 border-amber-400 border-t-transparent animate-spin shrink-0" />
                            ) : step.status === "error" ? (
                              <AlertTriangle className="w-3 h-3 mt-0.5 text-rose-400 shrink-0" />
                            ) : (
                              <Check className="w-3 h-3 mt-0.5 text-emerald-400 shrink-0" />
                            )}
                            <div className="min-w-0 flex-1">
                              <span className="text-sky-400 font-semibold">
                                {formatToolName(step.name)}
                              </span>
                              {step.args?.path && (
                                <span className="text-slate-400 ml-1">
                                  ({step.args.path})
                                </span>
                              )}
                              {step.summary && (
                                <div className="text-slate-400 text-[10px] truncate">
                                  {step.summary}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Proposed File Edits / Diff Cards */}
                {msg.role === "assistant" && msg.changes && msg.changes.length > 0 && (
                  <div className="mb-2.5 space-y-2">
                    {msg.changes.map((chg) => (
                      <FileChangeCard
                        key={chg.id}
                        change={chg}
                        onApply={() => {
                          onApplyFileChange(chg);
                          updateChangeStatus(msg.id, chg.id, "applied");
                        }}
                        onRevert={() => {
                          onRevertFileChange(chg);
                          updateChangeStatus(msg.id, chg.id, "reverted");
                        }}
                        onReject={() => updateChangeStatus(msg.id, chg.id, "rejected")}
                        onOpenFile={onOpenFile}
                      />
                    ))}

                    {pendingCount > 1 && (
                      <button
                        type="button"
                        onClick={() => handleApplyAllInMsg(msg)}
                        className="w-full py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold text-[11px] flex items-center justify-center space-x-1.5 transition cursor-pointer shadow"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        <span>Apply All {pendingCount} Changes</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Message Text */}
                {msg.content ? (
                  msg.role === "user" ? (
                    <div className="text-xs whitespace-pre-wrap break-words leading-relaxed">
                      {msg.content}
                    </div>
                  ) : (
                    <MarkdownMessageContent
                      content={msg.content}
                      hasActiveFile={Boolean(activeFile && !activeFile.isFolder)}
                      onInsertAtCursor={onInsertAtCursor}
                      onReplaceActiveFile={onReplaceActiveFile}
                    />
                  )
                ) : msg.isStreaming && !msg.error ? (
                  <div className="flex items-center space-x-2 text-xs text-slate-400 py-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 animate-spin" />
                    <span>{statusLabel || "Synthesizing..."}</span>
                  </div>
                ) : null}

                {/* Error Banner */}
                {msg.error && (
                  <div className="mt-2 p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-200 text-[11px] flex items-start space-x-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    <span className="break-words">{msg.error}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Coding Action Chips */}
      {!isRunning && activeFile && !activeFile.isFolder && (
        <div className="px-2.5 py-1.5 border-t border-[#181a1f] bg-[#1a1d24] flex items-center gap-1.5 overflow-x-auto custom-scrollbar shrink-0">
          {diagnostics.length > 0 && (
            <button
              type="button"
              onClick={() =>
                runAgentPrompt(
                  `Fix all ${diagnostics.length} diagnostic issue(s) in ${activeFile.path} and verify with lint check.`,
                  "agent"
                )
              }
              className="flex items-center space-x-1 px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[10px] font-semibold whitespace-nowrap transition cursor-pointer"
            >
              <Zap className="w-3 h-3" />
              <span>Fix {diagnostics.length} Issues</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              runAgentPrompt(
                selectedCodeSegment
                  ? `Explain the selected code in ${activeFile.path}.`
                  : `Explain what ${activeFile.path} does and how it connects to the rest of the workspace.`,
                "ask"
              )
            }
            className="px-2 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold whitespace-nowrap transition cursor-pointer"
          >
            Explain
          </button>
          <button
            type="button"
            onClick={() =>
              runAgentPrompt(
                `Refactor and improve ${activeFile.path} for readability, edge-case safety, and clean structure.`,
                "agent"
              )
            }
            className="px-2 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold whitespace-nowrap transition cursor-pointer"
          >
            Refactor
          </button>
          <button
            type="button"
            onClick={() =>
              runAgentPrompt(
                `Review the project and suggest or add helpful improvements for ${activeFile.path}.`,
                "agent"
              )
            }
            className="px-2 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold whitespace-nowrap transition cursor-pointer"
          >
            Enhance
          </button>
        </div>
      )}

      {/* Context Pills & File Attachment */}
      <div className="px-2.5 pt-1.5 bg-[#21252b] border-t border-[#181a1f] flex flex-wrap items-center gap-1 relative shrink-0">
        {activeFile && !activeFile.isFolder && (
          <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-slate-800/90 text-[10px] font-mono text-emerald-400 border border-slate-700/60">
            <FileCode className="w-2.5 h-2.5" />
            <span>{activeFile.name}</span>
          </span>
        )}
        {selectedCodeSegment && (
          <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-[10px] font-mono text-amber-300 border border-amber-500/30">
            <span>Selection ({selectedCodeSegment.length} chars)</span>
          </span>
        )}
        {attachedPaths.map((p) => (
          <span
            key={p}
            className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-sky-500/15 text-[10px] font-mono text-sky-300 border border-sky-500/30"
          >
            <span>{p}</span>
            <button
              type="button"
              onClick={() => setAttachedPaths((prev) => prev.filter((item) => item !== p))}
              className="hover:text-white cursor-pointer"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </span>
        ))}

        <button
          type="button"
          onClick={() => setShowFilePicker(!showFilePicker)}
          className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 text-[10px] transition cursor-pointer"
          title="Attach workspace files to prompt context"
        >
          <AtSign className="w-2.5 h-2.5" />
          <span>Context</span>
        </button>

        {showFilePicker && (
          <div className="absolute bottom-full left-2.5 mb-1 w-60 max-h-44 overflow-y-auto bg-[#1b1f26] border border-slate-700 rounded-md shadow-2xl py-1 z-50 custom-scrollbar">
            <div className="px-2.5 py-1 text-[9.5px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-800">
              Attach File Context
            </div>
            {workspaceTextFiles.map((f) => {
              const isAdded = attachedPaths.includes(f.path);
              return (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    setAttachedPaths((prev) =>
                      isAdded ? prev.filter((p) => p !== f.path) : [...prev, f.path]
                    );
                    setShowFilePicker(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 hover:bg-slate-800 text-[11px] font-mono flex items-center justify-between text-slate-300 cursor-pointer"
                >
                  <span className="truncate">{f.path}</span>
                  {isAdded && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Prompt Input Form */}
      <form onSubmit={handleSubmit} className="p-2 bg-[#21252b] shrink-0">
        <div className="flex items-end space-x-1.5 bg-slate-950 p-1.5 rounded-md border border-slate-800 focus-within:border-amber-500/50 transition">
          <textarea
            ref={inputRef}
            rows={2}
            placeholder={
              mode === "agent"
                ? "Ask Agent to build, edit multiple files, or fix bugs... (Enter to send)"
                : "Ask a question about your code... (Enter to send)"
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            className="w-full bg-transparent text-xs text-white px-1.5 py-1 outline-none resize-none custom-scrollbar leading-relaxed"
            id="copilot-input-box"
          />

          {isRunning ? (
            <button
              type="button"
              onClick={stopGeneration}
              className="bg-rose-600 hover:bg-rose-500 text-white p-1.5 rounded-md transition select-none shrink-0 cursor-pointer"
              title="Stop generation"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="bg-amber-500 hover:bg-amber-400 text-slate-950 p-1.5 rounded-md transition select-none shrink-0 disabled:bg-slate-800 disabled:text-slate-500 cursor-pointer"
              id="copilot-btn-submit"
              title="Send prompt"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
