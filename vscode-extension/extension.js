const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vscode = require("vscode");

let panel = null;
let sidebarView = null;
let serverHandle = null;

function resolveCoreRoot(extensionPath) {
  const cfg = vscode.workspace.getConfiguration("codegraphSentinel");
  const custom = cfg && cfg.get("corePath");
  const candidates = [
    custom,
    extensionPath && path.join(extensionPath, "core"),
    path.join(os.homedir(), ".gemini", "config", "plugins", "codegraph-sentinel"),
    path.join(os.homedir(), "Desktop", "codegraph-sentinel"),
    path.join(os.homedir(), "codegraph-sentinel"),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "dist", "viewer", "live-server.js")) ||
      fs.existsSync(path.join(dir, "dist-plugin", "dist", "cli.js"))
    ) {
      return dir;
    }
  }
  return path.join(os.homedir(), "Desktop", "codegraph-sentinel");
}

function getWorkspaceRoot(extensionPath) {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  return folder ? folder.uri.fsPath : resolveCoreRoot(extensionPath);
}

async function ensureBackend(context) {
  const extPath = context ? context.extensionPath : "";
  const workspaceRoot = getWorkspaceRoot(extPath);
  if (serverHandle && serverHandle.workspace === workspaceRoot) {
    return serverHandle;
  }
  if (serverHandle) {
    try { serverHandle.close(); } catch {}
    serverHandle = null;
  }

  const coreRoot = resolveCoreRoot(extPath);
  const liveServerJs = path.join(coreRoot, "dist", "viewer", "live-server.js");
  const mod = await import(pathToFileURL(liveServerJs).href);
  serverHandle = await mod.startLiveServer({
    workspace: workspaceRoot,
    port: 4177,
    openBrowser: false,
  });
  return serverHandle;
}

async function listEditorModels() {
  if (!vscode.lm || typeof vscode.lm.selectChatModels !== "function") {
    return [];
  }
  try {
    const models = await vscode.lm.selectChatModels({});
    return (models || []).map((m) => ({
      id: m.id || "",
      name: m.name || m.id || "Editor Model",
      vendor: m.vendor || "",
      family: m.family || "",
    }));
  } catch {
    return [];
  }
}

async function explainWithEditorModel(prompt, langName, preferredModelId) {
  // Try VS Code / Antigravity native Language Model API first (zero API key required)
  if (!vscode.lm || typeof vscode.lm.selectChatModels !== "function") {
    return { ok: false, reason: "lm_unavailable" };
  }
  try {
    let models = await vscode.lm.selectChatModels({});
    if (!models || models.length === 0) {
      return { ok: false, reason: "no_models" };
    }
    const model = (preferredModelId && models.find((m) => m.id === preferredModelId || m.name === preferredModelId)) || models[0];
    const messages = [
      vscode.LanguageModelChatMessage.User(
        `You are a precise code architecture assistant. Reply strictly in ${langName}. Never switch to another language.\n\n${prompt}`,
      ),
    ];
    const tokenSource = new vscode.CancellationTokenSource();
    const timer = setTimeout(() => tokenSource.cancel(), 45000);
    let text = "";
    try {
      const response = await model.sendRequest(messages, {}, tokenSource.token);
      for await (const fragment of response.text) {
        text += fragment;
      }
    } finally {
      clearTimeout(timer);
      tokenSource.dispose();
    }
    if (!text.trim()) {
      return { ok: false, reason: "empty_response" };
    }
    return {
      ok: true,
      provider: model.name || model.id || "editor-lm",
      text: text.trim(),
    };
  } catch (err) {
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
}

function getIframeHtml(url) {
  const bust = `${url}/?embed=ide&t=${Date.now()}`;
  return `<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  html, body, iframe {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    border: 0;
    overflow: hidden;
    background: #0b0f14;
  }
</style>
</head>
<body>
  <iframe id="cgFrame" src="${bust}" allow="clipboard-read; clipboard-write"></iframe>
  <script>
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById("cgFrame");
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.source === "codegraph-ui") {
        vscode.postMessage(msg);
      } else if (msg.source === "codegraph-host" && frame && frame.contentWindow) {
        frame.contentWindow.postMessage(msg, "*");
      }
    });
  </script>
</body>
</html>`;
}

function wireWebviewMessages(webview) {
  webview.onDidReceiveMessage(async (msg) => {
    if (!msg || msg.source !== "codegraph-ui") return;
    if (msg.type === "cg_open_file" && msg.file) {
      try {
        const root = getWorkspaceRoot();
        const abs = path.isAbsolute(msg.file) ? msg.file : path.join(root, msg.file);
        const line = Math.max(0, (Number(msg.line) || 1) - 1);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
        const pos = new vscode.Position(line, 0);
        await vscode.window.showTextDocument(doc, {
          viewColumn: vscode.ViewColumn.One,
          selection: new vscode.Range(pos, pos),
          preserveFocus: false,
        });
      } catch {}
      return;
    }
    if (msg.type === "cg_list_editor_models") {
      const models = await listEditorModels();
      webview.postMessage({
        source: "codegraph-host",
        type: "cg_editor_models",
        reqId: msg.reqId,
        models,
      });
      return;
    }
    if (msg.type === "cg_explain") {
      const reqId = msg.reqId;
      const result = await explainWithEditorModel(
        msg.prompt || "",
        msg.langName || "English",
        msg.modelId || "",
      );
      if (result.ok) {
        webview.postMessage({
          source: "codegraph-host",
          type: "cg_explain_result",
          reqId,
          ok: true,
          provider: result.provider,
          explanation: result.text,
        });
      } else {
        try {
          if (msg.prompt) await vscode.env.clipboard.writeText(msg.prompt);
        } catch {}
        webview.postMessage({
          source: "codegraph-host",
          type: "cg_explain_result",
          reqId,
          ok: false,
          copied: true,
          reason: result.reason,
        });
      }
    }
  });
}

async function openOrFocusPanel(context) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside, true);
    return;
  }
  const handle = await ensureBackend(context);
  panel = vscode.window.createWebviewPanel(
    "codegraph.livePanel",
    "CodeGraph Sentinel",
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    {
      enableScripts: true,
      retainContextWhenHidden: true,
    },
  );
  panel.iconPath = vscode.Uri.file(path.join(context.extensionPath, "media", "icon.svg"));
  panel.webview.html = getIframeHtml(handle.url);
  wireWebviewMessages(panel.webview);
  panel.onDidDispose(() => {
    panel = null;
  });
}

async function togglePanel(context) {
  if (panel) {
    panel.dispose();
    panel = null;
  } else {
    await openOrFocusPanel(context);
  }
}

function activate(context) {
  const provider = {
    async resolveWebviewView(webviewView) {
      sidebarView = webviewView;
      webviewView.webview.options = { enableScripts: true };
      try {
        const handle = await ensureBackend(context);
        webviewView.webview.html = getIframeHtml(handle.url);
        wireWebviewMessages(webviewView.webview);
      } catch (err) {
        webviewView.webview.html = `<body style="background:#0b0f14;color:#e6edf3;font-family:sans-serif;padding:16px">CodeGraph error: ${String(err)}</body>`;
      }
      webviewView.onDidDispose(() => {
        if (sidebarView === webviewView) sidebarView = null;
      });
    },
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("codegraph.sidebarView", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("codegraph.openMap", () => openOrFocusPanel(context)),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("codegraph.toggleMap", () => togglePanel(context)),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("codegraph.reindex", async () => {
      const handle = await ensureBackend(context);
      await fetch(`${handle.url}/api/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reindex", force: true }),
      });
      vscode.window.showInformationMessage("CodeGraph Sentinel: Workspace re-indexed.");
    }),
  );

  // Clean status bar toggle button (always visible inside the IDE bottom bar)
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.text = "$(type-hierarchy) CodeGraph";
  statusItem.tooltip = "Open / Close CodeGraph Sentinel Live Map";
  statusItem.command = "codegraph.toggleMap";
  statusItem.show();
  context.subscriptions.push(statusItem);

  // Live IDE activity bridge: highlights any file opened, viewed, or saved in Antigravity IDE
  const notifyFile = (doc, editing) => {
    if (!serverHandle || !doc || doc.uri.scheme !== "file") return;
    fetch(`${serverHandle.url}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "inspect_file", file: doc.uri.fsPath, editing }),
    }).catch(() => {});
  };

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) notifyFile(editor.document, false);
    }),
  );
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      notifyFile(doc, true);
    }),
  );
}

function deactivate() {
  if (serverHandle) {
    try { serverHandle.close(); } catch {}
    serverHandle = null;
  }
}

module.exports = { activate, deactivate };
