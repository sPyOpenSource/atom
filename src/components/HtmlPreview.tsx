import React, { useState, useEffect, useRef, useMemo } from "react";
import { 
  Globe, 
  RotateCw, 
  Smartphone, 
  Tablet, 
  Monitor, 
  Laptop, 
  Maximize2, 
  Minimize2, 
  Columns, 
  Rows, 
  X, 
  Terminal, 
  Trash2, 
  ExternalLink, 
  Copy, 
  Check, 
  Sparkles, 
  Play, 
  AlertCircle, 
  Info, 
  ChevronDown, 
  ChevronUp,
  FileCode,
  Layers
} from "lucide-react";
import { VirtualFile, AtomTheme } from "../types";

interface ConsoleLogItem {
  id: string;
  type: "log" | "warn" | "error" | "info" | "alert";
  message: string;
  timestamp: string;
}

interface HtmlPreviewProps {
  file: VirtualFile;
  files: VirtualFile[];
  theme: AtomTheme;
  style: any;
  onClose?: () => void;
  layout?: "split-right" | "split-bottom" | "full";
  onChangeLayout?: (mode: "split-right" | "split-bottom" | "full") => void;
  onUpdateFileContent?: (path: string, newContent: string) => void;
}

type DeviceMode = "responsive" | "desktop" | "laptop" | "tablet" | "mobile";

export default function HtmlPreview({
  file,
  files,
  theme,
  style,
  onClose,
  layout = "split-right",
  onChangeLayout,
  onUpdateFileContent
}: HtmlPreviewProps) {
  const [device, setDevice] = useState<DeviceMode>("responsive");
  const [zoom, setZoom] = useState<number>(100);
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [isConsoleOpen, setIsConsoleOpen] = useState<boolean>(false);
  const [consoleFilter, setConsoleFilter] = useState<"all" | "error" | "warn" | "log">("all");
  const [logs, setLogs] = useState<ConsoleLogItem[]>([]);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [jsPrompt, setJsPrompt] = useState<string>("");
  const [showTemplateMenu, setShowTemplateMenu] = useState<boolean>(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const consoleBottomRef = useRef<HTMLDivElement>(null);

  // Listen for console and alert messages from iframe bridge
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data && event.data.source === "atom-html-preview") {
        const { type, message, timestamp } = event.data;
        const newLog: ConsoleLogItem = {
          id: Math.random().toString(36).substring(2, 9),
          type: type || "log",
          message: typeof message === "string" ? message : JSON.stringify(message),
          timestamp: timestamp || new Date().toLocaleTimeString()
        };
        setLogs(prev => [...prev.slice(-150), newLog]);
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  // Auto-scroll console
  useEffect(() => {
    if (isConsoleOpen && consoleBottomRef.current) {
      consoleBottomRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, isConsoleOpen]);

  // Clean, robust HTML processor that inlines linked CSS and scripts, creates importmaps, and adds bridge
  const compiledHtml = useMemo(() => {
    let rawHtml = file.content;
    const currentFolder = file.path.substring(0, file.path.lastIndexOf("/")) || "";

    // Helper to find a file by relative or absolute path
    const resolveFile = (refPath: string): VirtualFile | undefined => {
      // 1. Clean query/hashes
      const cleanRef = refPath.split("?")[0].split("#")[0].trim();
      
      // Exact match
      let match = files.find(f => f.path === cleanRef && !f.isFolder);
      if (match) return match;

      // Leading slash match
      if (!cleanRef.startsWith("/")) {
        match = files.find(f => f.path === "/" + cleanRef && !f.isFolder);
        if (match) return match;

        // Relative to folder
        const joined = `${currentFolder}/${cleanRef}`.replace(/\/+/g, "/");
        match = files.find(f => f.path === joined && !f.isFolder);
        if (match) return match;
      }

      // Match by filename alone if unique
      const filename = cleanRef.split("/").pop();
      match = files.find(f => f.name === filename && !f.isFolder);
      return match;
    };

    // 1. Inline <link rel="stylesheet" href="...">
    rawHtml = rawHtml.replace(/<link\s+[^>]*href=["']([^"']+)["'][^>]*>/gi, (match, href) => {
      if (match.toLowerCase().includes('rel="stylesheet"') || match.toLowerCase().includes("rel='stylesheet'")) {
        const matchedCss = resolveFile(href);
        if (matchedCss) {
          return `<style data-source="${matchedCss.name}">\n/* Inlined from ${matchedCss.path} */\n${matchedCss.content}\n</style>`;
        }
      }
      return match;
    });

    // Also handle reverse attribute order: <link rel="stylesheet" ... href="...">
    rawHtml = rawHtml.replace(/<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (match, href) => {
      const matchedCss = resolveFile(href);
      if (matchedCss) {
        return `<style data-source="${matchedCss.name}">\n/* Inlined from ${matchedCss.path} */\n${matchedCss.content}\n</style>`;
      }
      return match;
    });

    // 2. Build JavaScript Module Import Map for local modules
    const importMapEntries: Record<string, string> = {};
    files.filter(f => !f.isFolder && (f.name.endsWith(".js") || f.name.endsWith(".mjs"))).forEach(jsFile => {
      const dataUri = `data:text/javascript;charset=utf-8,${encodeURIComponent(jsFile.content)}`;
      // Map multiple variations: e.g. "./utils.js", "/src/utils.js", "src/utils.js", "./src/utils.js", "utils.js"
      importMapEntries[jsFile.path] = dataUri;
      importMapEntries["." + jsFile.path] = dataUri;
      importMapEntries[jsFile.path.replace(/^\//, "")] = dataUri;
      importMapEntries["./" + jsFile.path.replace(/^\//, "")] = dataUri;
      importMapEntries[jsFile.name] = dataUri;
      importMapEntries["./" + jsFile.name] = dataUri;
    });

    const importMapTag = Object.keys(importMapEntries).length > 0 ? `
      <script type="importmap">
      ${JSON.stringify({ imports: importMapEntries }, null, 2)}
      </script>
    ` : "";

    // 3. Inline or replace <script src="...">
    rawHtml = rawHtml.replace(/<script\s+[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (match, src) => {
      const matchedJs = resolveFile(src);
      if (matchedJs) {
        return `<script type="module" data-source="${matchedJs.name}">\n// Inlined from ${matchedJs.path}\n${matchedJs.content}\n</script>`;
      }
      return match;
    });

    // 4. Inject Console & Alert Bridge script
    const bridgeScript = `
      <script id="__atom_preview_bridge__">
      (function() {
        const sendMsg = function(type, message) {
          try {
            window.parent.postMessage({
              source: 'atom-html-preview',
              type: type,
              message: message,
              timestamp: new Date().toLocaleTimeString()
            }, '*');
          } catch(e) {}
        };

        const origLog = console.log;
        const origWarn = console.warn;
        const origError = console.error;
        const origInfo = console.info;

        console.log = function(...args) {
          origLog.apply(console, args);
          sendMsg('log', args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
        };
        console.warn = function(...args) {
          origWarn.apply(console, args);
          sendMsg('warn', args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
        };
        console.error = function(...args) {
          origError.apply(console, args);
          sendMsg('error', args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
        };
        console.info = function(...args) {
          origInfo.apply(console, args);
          sendMsg('info', args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
        };

        window.addEventListener('error', function(e) {
          sendMsg('error', (e.message || 'Script error') + (e.filename ? ' in ' + e.filename + ':' + e.lineno : ''));
        });

        // Non-blocking in-preview alert notification
        window.alert = function(msg) {
          sendMsg('alert', String(msg));
          let toast = document.getElementById('__atom_alert_toast__');
          if (!toast) {
            toast = document.createElement('div');
            toast.id = '__atom_alert_toast__';
            toast.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:999999;background:#18181b;color:#f4f4f5;padding:12px 18px;border-radius:8px;box-shadow:0 12px 30px rgba(0,0,0,0.6);font-family:system-ui,-apple-system,sans-serif;font-size:13px;border-left:4px solid #6366f1;display:flex;align-items:center;gap:12px;border:1px solid #27272a;transition:all 0.25s ease;';
            document.body.appendChild(toast);
          }
          toast.innerHTML = '<span style="color:#818cf8;font-weight:700;">[Notice]</span> <span>' + String(msg) + '</span>';
          toast.style.display = 'flex';
          toast.style.opacity = '1';
          setTimeout(function() {
            if (toast) {
              toast.style.opacity = '0';
              setTimeout(() => { if (toast) toast.style.display = 'none'; }, 250);
            }
          }, 3500);
        };
      })();
      </script>
    `;

    // Insert importmap and bridge into <head> or at very top
    if (rawHtml.includes("<head>")) {
      return rawHtml.replace("<head>", `<head>\n${importMapTag}\n${bridgeScript}`);
    } else if (rawHtml.includes("<html>")) {
      return rawHtml.replace("<html>", `<html><head>\n${importMapTag}\n${bridgeScript}</head>`);
    } else {
      return `<!DOCTYPE html><html><head>${importMapTag}${bridgeScript}</head><body>${rawHtml}</body></html>`;
    }
  }, [file.content, file.path, files]);

  // Execute custom JS in iframe
  const handleRunJs = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jsPrompt.trim() || !iframeRef.current?.contentWindow) return;
    try {
      const code = jsPrompt.trim();
      const win = iframeRef.current.contentWindow as Window & { eval: (script: string) => unknown };
      const result = win.eval(code);
      setLogs(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(2, 9),
          type: "info",
          message: `> ${code}\n< ${result !== undefined ? (typeof result === "object" ? JSON.stringify(result) : String(result)) : "undefined"}`,
          timestamp: new Date().toLocaleTimeString()
        }
      ]);
      setJsPrompt("");
    } catch (err: any) {
      setLogs(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(2, 9),
          type: "error",
          message: `> ${jsPrompt}\n! Error: ${err.message || String(err)}`,
          timestamp: new Date().toLocaleTimeString()
        }
      ]);
    }
  };

  const handleCopyUrl = () => {
    navigator.clipboard.writeText(`http://localhost:3000${file.path}`);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleRefresh = () => {
    setReloadKey(prev => prev + 1);
  };

  const handleClearLogs = () => {
    setLogs([]);
  };

  // Device dimensions
  const getDeviceDimensions = () => {
    switch (device) {
      case "mobile":
        return { width: "375px", height: "667px", label: "Mobile (iPhone SE/375px)" };
      case "tablet":
        return { width: "768px", height: "1024px", label: "Tablet (iPad/768px)" };
      case "laptop":
        return { width: "1024px", height: "768px", label: "Laptop (1024px)" };
      case "desktop":
        return { width: "1280px", height: "800px", label: "Desktop (1280px)" };
      case "responsive":
      default:
        return { width: "100%", height: "100%", label: "Responsive (100%)" };
    }
  };

  const dimensions = getDeviceDimensions();
  const errorCount = logs.filter(l => l.type === "error").length;
  const warnCount = logs.filter(l => l.type === "warn").length;

  const filteredLogs = logs.filter(l => {
    if (consoleFilter === "error") return l.type === "error";
    if (consoleFilter === "warn") return l.type === "warn";
    if (consoleFilter === "log") return l.type === "log" || l.type === "info";
    return true;
  });

  // Sample templates user can load
  const loadTemplate = (templateName: string) => {
    if (!onUpdateFileContent) return;
    let newHtml = "";
    if (templateName === "canvas") {
      newHtml = `<!doctype html>
<html>
<head>
  <title>Cyberpunk Particle Canvas</title>
  <style>
    body {
      margin: 0;
      background: #0f172a;
      overflow: hidden;
      font-family: system-ui, sans-serif;
      color: #38bdf8;
    }
    #hud {
      position: absolute;
      top: 20px;
      left: 20px;
      background: rgba(15, 23, 42, 0.85);
      border: 1px solid #38bdf8;
      border-radius: 8px;
      padding: 12px 18px;
      backdrop-filter: blur(8px);
      box-shadow: 0 0 20px rgba(56, 189, 248, 0.2);
    }
    button {
      background: #0284c7;
      color: white;
      border: none;
      padding: 6px 12px;
      border-radius: 4px;
      cursor: pointer;
      font-weight: 600;
      margin-top: 8px;
    }
    button:hover { background: #0369a1; }
  </style>
</head>
<body>
  <div id="hud">
    <h2 style="margin: 0 0 6px 0; font-size: 16px;">⚛️ Interactive Particle Flux</h2>
    <p style="margin: 0; font-size: 12px; opacity: 0.8;">Move your cursor to warp the energy field.</p>
    <button onclick="resetParticles()">Regenerate Stars</button>
  </div>
  <canvas id="stage"></canvas>

  <script>
    const canvas = document.getElementById('stage');
    const ctx = canvas.getContext('2d');
    let width = canvas.width = window.innerWidth;
    let height = canvas.height = window.innerHeight;

    window.addEventListener('resize', () => {
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    });

    let mouse = { x: width / 2, y: height / 2 };
    window.addEventListener('mousemove', (e) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    });

    let particles = [];
    function resetParticles() {
      particles = Array.from({ length: 90 }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 1.5,
        vy: (Math.random() - 0.5) * 1.5,
        radius: Math.random() * 2.5 + 1,
        color: ['#38bdf8', '#818cf8', '#c084fc', '#34d399'][Math.floor(Math.random() * 4)]
      }));
      console.log("Regenerated " + particles.length + " quantum particles!");
    }
    resetParticles();

    function loop() {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.2)';
      ctx.fillRect(0, 0, width, height);

      particles.forEach((p, idx) => {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;

        // Draw connections
        for (let j = idx + 1; j < particles.length; j++) {
          const p2 = particles[j];
          const dist = Math.hypot(p.x - p2.x, p.y - p2.y);
          if (dist < 100) {
            ctx.strokeStyle = \`rgba(56, 189, 248, \${1 - dist / 100 * 0.8})\`;
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
        }

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
      });

      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`;
    } else if (templateName === "dashboard") {
      newHtml = `<!doctype html>
<html>
<head>
  <title>Modern Analytics Card</title>
  <style>
    body {
      background: #090d16;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0;
      padding: 30px;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 90vh;
    }
    .card {
      background: #111827;
      border: 1px solid #1f2937;
      border-radius: 14px;
      padding: 24px;
      width: 100%;
      max-width: 440px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.4);
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 9999px;
      font-size: 11px;
      font-weight: 700;
      background: rgba(16, 185, 129, 0.15);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.3);
    }
    h2 { margin: 12px 0 4px; font-size: 22px; color: #f9fafb; }
    p { margin: 0 0 16px; color: #9ca3af; font-size: 13px; }
    .stat {
      font-size: 36px;
      font-weight: 800;
      color: #60a5fa;
      letter-spacing: -0.5px;
    }
    .btn {
      display: block;
      width: 100%;
      background: #3b82f6;
      color: white;
      text-align: center;
      padding: 10px 0;
      border-radius: 8px;
      font-weight: 600;
      border: none;
      cursor: pointer;
      margin-top: 20px;
      transition: background 0.2s;
    }
    .btn:hover { background: #2563eb; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">LIVE METRICS</span>
    <h2>Atom IDE Cloud Flux</h2>
    <p>Real-time microservices throughput and load stats.</p>
    <div class="stat" id="counter">1,248 ops/sec</div>
    <button class="btn" id="boostBtn">Accelerate Pipeline</button>
  </div>

  <script>
    let ops = 1248;
    const counter = document.getElementById('counter');
    const btn = document.getElementById('boostBtn');

    setInterval(() => {
      ops += Math.floor(Math.random() * 21) - 10;
      counter.innerText = ops.toLocaleString() + ' ops/sec';
    }, 1200);

    btn.addEventListener('click', () => {
      ops += 500;
      counter.innerText = ops.toLocaleString() + ' ops/sec';
      console.log("Pipeline accelerated! Current throughput: " + ops);
      alert("Pipeline boosted! Added 500 ops/sec.");
    });
  </script>
</body>
</html>`;
    }
    onUpdateFileContent(file.path, newHtml);
    setShowTemplateMenu(false);
  };

  return (
    <div className={`flex flex-col h-full w-full bg-[#1e2227] text-slate-200 overflow-hidden font-sans select-none border-l ${style.border}`}>
      {/* Browser Bar */}
      <div className="flex items-center justify-between px-3 py-2 bg-[#21252b] border-b border-[#181a1f] text-xs shrink-0 gap-2">
        {/* Left: Navigation and File details */}
        <div className="flex items-center space-x-1.5 shrink-0">
          <button
            onClick={handleRefresh}
            className="p-1 hover:bg-slate-700/70 rounded text-slate-400 hover:text-slate-100 transition cursor-pointer"
            title="Reload HTML preview"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>

          <span className="flex items-center space-x-1.5 px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px] font-mono font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>LIVE PREVIEW</span>
          </span>
        </div>

        {/* Center: Address Bar Simulator */}
        <div className="flex-1 max-w-md mx-auto flex items-center bg-[#181a1f] px-2.5 py-1 rounded border border-slate-700/40 text-[11px] text-slate-300 font-mono">
          <Globe className="w-3 h-3 text-sky-400 mr-2 shrink-0" />
          <span className="truncate text-slate-400">http://localhost:3000</span>
          <span className="text-white font-semibold truncate">{file.path}</span>
          <button
            onClick={handleCopyUrl}
            className="ml-auto pl-1.5 text-slate-500 hover:text-slate-200 transition"
            title="Copy local preview URL"
          >
            {copiedUrl ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          </button>
        </div>

        {/* Right: Viewport Mode / Presets / Layout Controls */}
        <div className="flex items-center space-x-1 shrink-0">
          {/* Device Presets */}
          <div className="flex items-center bg-[#181a1f] rounded p-0.5 border border-slate-800">
            <button
              onClick={() => setDevice("responsive")}
              className={`p-1 rounded transition cursor-pointer ${
                device === "responsive" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
              }`}
              title="Responsive: 100% width"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setDevice("desktop")}
              className={`p-1 rounded transition cursor-pointer ${
                device === "desktop" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
              }`}
              title="Desktop: 1280px"
            >
              <Monitor className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setDevice("tablet")}
              className={`p-1 rounded transition cursor-pointer ${
                device === "tablet" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
              }`}
              title="Tablet: 768px"
            >
              <Tablet className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setDevice("mobile")}
              className={`p-1 rounded transition cursor-pointer ${
                device === "mobile" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
              }`}
              title="Mobile: 375px"
            >
              <Smartphone className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Quick templates drop-in */}
          {onUpdateFileContent && (
            <div className="relative">
              <button
                onClick={() => setShowTemplateMenu(!showTemplateMenu)}
                className="px-2 py-1 rounded bg-[#282c34] hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/60 text-[10px] font-bold flex items-center space-x-1 cursor-pointer"
                title="Load sample HTML templates"
              >
                <Sparkles className="w-3 h-3 text-amber-400" />
                <span className="hidden sm:inline">Templates</span>
              </button>

              {showTemplateMenu && (
                <div className="absolute right-0 mt-1 w-56 bg-[#21252b] border border-[#181a1f] shadow-2xl rounded-md py-1.5 z-50 text-xs">
                  <div className="px-3 py-1 text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                    Insert HTML Template
                  </div>
                  <button
                    onClick={() => loadTemplate("canvas")}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-700/70 text-slate-200 flex items-center space-x-2 cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5 text-sky-400" />
                    <span>Cyberpunk Particle Canvas</span>
                  </button>
                  <button
                    onClick={() => loadTemplate("dashboard")}
                    className="w-full text-left px-3 py-1.5 hover:bg-slate-700/70 text-slate-200 flex items-center space-x-2 cursor-pointer"
                  >
                    <Monitor className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Real-Time Analytics Card</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Layout Mode Selectors */}
          {onChangeLayout && (
            <div className="flex items-center bg-[#181a1f] rounded p-0.5 border border-slate-800 ml-1">
              <button
                onClick={() => onChangeLayout("split-right")}
                className={`p-1 rounded transition cursor-pointer ${
                  layout === "split-right" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
                }`}
                title="Split Side-by-Side (Editor Left, Preview Right)"
              >
                <Columns className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onChangeLayout("split-bottom")}
                className={`p-1 rounded transition cursor-pointer ${
                  layout === "split-bottom" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
                }`}
                title="Split Stacked (Editor Top, Preview Bottom)"
              >
                <Rows className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onChangeLayout("full")}
                className={`p-1 rounded transition cursor-pointer ${
                  layout === "full" ? "bg-slate-700 text-sky-400 shadow-xs" : "text-slate-400 hover:text-slate-200"
                }`}
                title="Full Preview Pane"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Close preview button */}
          {onClose && (
            <button
              onClick={onClose}
              className="p-1 hover:bg-slate-700 text-slate-400 hover:text-white rounded transition ml-1 cursor-pointer"
              title="Close HTML preview"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Preview Screen */}
      <div className="flex-1 relative overflow-auto bg-[#181a1f] flex items-center justify-center p-2 custom-scrollbar">
        <div 
          className="transition-all duration-200 bg-white shadow-2xl relative flex flex-col overflow-hidden"
          style={{
            width: dimensions.width,
            height: dimensions.height,
            maxWidth: "100%",
            maxHeight: "100%",
            borderRadius: device === "mobile" ? "24px" : device === "tablet" ? "14px" : "4px",
            border: device === "mobile" || device === "tablet" ? "8px solid #27272a" : "none"
          }}
        >
          {/* Mobile frame bezel header */}
          {device === "mobile" && (
            <div className="bg-[#27272a] h-5 w-full flex items-center justify-center shrink-0">
              <div className="w-16 h-2.5 bg-[#18181b] rounded-full" />
            </div>
          )}

          <iframe
            key={reloadKey}
            ref={iframeRef}
            srcDoc={compiledHtml}
            title={`Preview of ${file.name}`}
            sandbox="allow-scripts allow-modals allow-same-origin allow-forms allow-popups"
            className="w-full flex-1 border-none bg-white"
          />
        </div>
      </div>

      {/* Bottom Bar & Console Drawer */}
      <div className="bg-[#21252b] border-t border-[#181a1f] shrink-0 font-sans">
        {/* Toggle Bar */}
        <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-400">
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setIsConsoleOpen(!isConsoleOpen)}
              className={`flex items-center space-x-1.5 px-2 py-0.5 rounded cursor-pointer transition font-mono ${
                isConsoleOpen ? "bg-slate-700 text-sky-300 font-bold" : "hover:bg-slate-800 text-slate-300"
              }`}
            >
              <Terminal className="w-3.5 h-3.5 text-slate-400" />
              <span>Console</span>
              {logs.length > 0 && (
                <span className="bg-slate-800 text-slate-300 px-1.5 py-0.2 rounded-full text-[10px]">
                  {logs.length}
                </span>
              )}
              {errorCount > 0 && (
                <span className="bg-red-500/20 text-red-400 border border-red-500/30 px-1 py-0.2 rounded-full text-[9px] font-bold">
                  {errorCount} err
                </span>
              )}
              {warnCount > 0 && (
                <span className="bg-amber-500/20 text-amber-400 border border-amber-500/30 px-1 py-0.2 rounded-full text-[9px] font-bold">
                  {warnCount} warn
                </span>
              )}
              {isConsoleOpen ? <ChevronDown className="w-3 h-3 ml-1" /> : <ChevronUp className="w-3 h-3 ml-1" />}
            </button>
            <span className="text-slate-600">|</span>
            <span className="text-[10px] text-slate-500">
              Viewport: <span className="text-slate-300 font-mono">{dimensions.label}</span>
            </span>
          </div>

          <div className="flex items-center space-x-3 text-[10px] text-slate-500">
            <span>Auto-Reload On Code Edit</span>
            <span className="text-emerald-400">● Live</span>
          </div>
        </div>

        {/* Console Drawer Content */}
        {isConsoleOpen && (
          <div className="h-48 border-t border-slate-800 bg-[#181a1f] flex flex-col">
            {/* Console Toolbar */}
            <div className="flex items-center justify-between px-3 py-1 bg-[#21252b] border-b border-slate-800 text-[10px]">
              <div className="flex items-center space-x-1">
                <button
                  onClick={() => setConsoleFilter("all")}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    consoleFilter === "all" ? "bg-slate-700 text-white font-bold" : "text-slate-400 hover:text-white"
                  }`}
                >
                  All ({logs.length})
                </button>
                <button
                  onClick={() => setConsoleFilter("error")}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    consoleFilter === "error" ? "bg-red-900/50 text-red-300 font-bold" : "text-slate-400 hover:text-white"
                  }`}
                >
                  Errors ({errorCount})
                </button>
                <button
                  onClick={() => setConsoleFilter("warn")}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    consoleFilter === "warn" ? "bg-amber-900/50 text-amber-300 font-bold" : "text-slate-400 hover:text-white"
                  }`}
                >
                  Warnings ({warnCount})
                </button>
                <button
                  onClick={() => setConsoleFilter("log")}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    consoleFilter === "log" ? "bg-sky-900/50 text-sky-300 font-bold" : "text-slate-400 hover:text-white"
                  }`}
                >
                  Logs
                </button>
              </div>

              <button
                onClick={handleClearLogs}
                className="flex items-center space-x-1 text-slate-400 hover:text-rose-400 px-1.5 py-0.5 rounded hover:bg-slate-800 transition cursor-pointer"
                title="Clear console output"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </div>

            {/* Log list */}
            <div className="flex-1 overflow-y-auto p-2 font-mono text-[11px] space-y-1 custom-scrollbar">
              {filteredLogs.length === 0 ? (
                <div className="text-slate-600 italic px-2 py-3 select-none">
                  Console is empty. Any script console.log or runtime errors will appear here.
                </div>
              ) : (
                filteredLogs.map(log => {
                  let badgeColor = "text-sky-400";
                  let rowBg = "bg-slate-900/40";
                  if (log.type === "error") {
                    badgeColor = "text-red-400";
                    rowBg = "bg-red-950/20 text-red-200 border-l-2 border-red-500";
                  } else if (log.type === "warn") {
                    badgeColor = "text-amber-400";
                    rowBg = "bg-amber-950/20 text-amber-200 border-l-2 border-amber-500";
                  } else if (log.type === "alert") {
                    badgeColor = "text-purple-400";
                    rowBg = "bg-purple-950/20 text-purple-200 border-l-2 border-purple-500";
                  }

                  return (
                    <div key={log.id} className={`flex items-start px-2 py-1 rounded ${rowBg}`}>
                      <span className="text-slate-500 text-[10px] mr-2 shrink-0">{log.timestamp}</span>
                      <span className={`text-[10px] font-bold uppercase mr-2 shrink-0 ${badgeColor}`}>
                        [{log.type}]
                      </span>
                      <span className="whitespace-pre-wrap break-all text-slate-200">{log.message}</span>
                    </div>
                  );
                })
              )}
              <div ref={consoleBottomRef} />
            </div>

            {/* Command evaluator prompt */}
            <form onSubmit={handleRunJs} className="flex items-center px-2 py-1.5 bg-[#1e2227] border-t border-slate-800">
              <span className="text-sky-400 font-mono text-xs mr-2 font-bold select-none">&gt;</span>
              <input
                type="text"
                value={jsPrompt}
                onChange={e => setJsPrompt(e.target.value)}
                placeholder="Evaluate JavaScript in preview window (e.g. document.title)..."
                className="flex-1 bg-transparent text-slate-100 placeholder-slate-600 font-mono text-xs outline-none"
              />
              <button
                type="submit"
                disabled={!jsPrompt.trim()}
                className="px-2 py-0.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white rounded text-[10px] font-bold ml-2 cursor-pointer transition"
              >
                Run
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
