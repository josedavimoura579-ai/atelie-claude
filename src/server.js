// Ateliê do Claude — servidor MCP
// Dá ao Claude "mãos" (desenhar) e "olhos" (ver_tela) no app de desenho.
// Uso: node server.mjs          -> MCP por HTTP em http://localhost:3210/mcp
//      node server.mjs --stdio  -> MCP por stdio (Claude Code de terminal)
// Depois abra http://localhost:3210 no navegador do celular.
// Opcional: ATELIE_TOKEN=segredo exige "Authorization: Bearer segredo" no /mcp.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { WebSocketServer } from "ws";
import { z } from "zod";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || process.env.ATELIE_PORT || 3210);
const HOST = process.env.ATELIE_HOST || (process.env.PORT ? "0.0.0.0" : "127.0.0.1");
const TOKEN = process.env.ATELIE_TOKEN || "";
const STDIO = process.argv.includes("--stdio");
const DIR = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.join(DIR, "index.html");
const log = (...a) => console.error("[atelie]", ...a); // stdout é do MCP, log vai pro stderr

// ---------- servidor web + ponte com a página ----------
let page = null; // conexão WebSocket da página aberta
let nextId = 1;
const pending = new Map();

const web = http.createServer((req, res) => {
  if (req.url.startsWith("/mcp")) { handleMcp(req, res); return; }
  if (req.url === "/" || req.url.startsWith("/index.html")) {
    fs.readFile(PAGE, (err, data) => {
      if (err) { res.writeHead(500); res.end("index.html não encontrado ao lado do server.mjs"); return; }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(String(data).replace("<!--ATELIE_SERVER-->", `<script>window.ATELIE={token:${TOKEN ? "true" : "false"}}</script>`));
    });
  } else { res.writeHead(404); res.end(); }
});

const wss = new WebSocketServer({
  server: web,
  verifyClient: ({ req }) => !TOKEN || new URL(req.url, "http://x").searchParams.get("k") === TOKEN,
});
wss.on("connection", (ws) => {
  if (page) page.close();
  page = ws;
  log("página conectada");
  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
  });
  ws.on("close", () => { if (page === ws) { page = null; log("página desconectada"); } });
});

web.on("error", (e) => log("erro no servidor web:", e.code === "EADDRINUSE" ? `porta ${PORT} ocupada` : e.message));
web.listen(PORT, HOST, () => log(`app em http://localhost:${PORT}  |  MCP em http://localhost:${PORT}/mcp${TOKEN ? "  (com token)" : ""}`));

function ask(type, data = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!page || page.readyState !== 1) {
      reject(new Error(`O app não está aberto. Peça ao usuário para abrir http://localhost:${PORT} no navegador.`));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("O app demorou demais para responder.")); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    page.send(JSON.stringify({ id, type, ...data }));
  });
}

const text = (t) => ({ content: [{ type: "text", text: t }] });
const fail = (e) => ({ content: [{ type: "text", text: "Erro: " + e.message }], isError: true });

// ---------- servidor MCP ----------
const GUIA = `Você está conectado ao Ateliê do Claude, um app de desenho.
Canvas: 1080x1080 px, origem (0,0) no canto superior esquerdo, fundo branco.
Como desenhar bem:
1. Planeje a composição e use camadas (fundo, objetos, detalhes, contorno).
2. Desenhe do grande para o pequeno: formas básicas primeiro, detalhes depois.
3. Depois de cada etapa, chame ver_tela e confira o resultado antes de continuar.
4. Se algo ficou errado, use {"op":"undo"} ou {"op":"erase"} e refaça.
5. Traços (stroke) ficam suaves: passe vários pontos ao longo da curva.`;

const OPS = `Comandos aceitos (cada um é um objeto com "op"):
- stroke: {op, points:[[x,y],...], color?, size?, opacity?}
- erase: {op, points:[[x,y],...], size?}
- line: {op, from:[x,y], to:[x,y], color?, size?, opacity?}
- rect: {op, x, y, w, h, color?, size?, opacity?, fill?:true}
- ellipse: {op, cx, cy, rx, ry, color?, size?, opacity?, fill?:true}
- fill: {op, x, y, color?, opacity?}  (balde de tinta; lê todas as camadas visíveis)
- layer_add: {op, name?}   - layer_select: {op, index}
- clear: {op} (limpa a camada atual)   - undo: {op}
Cores em hexadecimal, ex. "#ff5a36". size em px. opacity de 0 a 1.`;

function buildMcp() {
const mcp = new McpServer({ name: "atelie-claude", version: "0.1.0" }, { instructions: GUIA + "\n\n" + OPS });

mcp.registerTool("desenhar", {
  title: "Desenhar",
  description: "Executa uma lista de comandos de desenho no canvas, em ordem.\n" + OPS,
  inputSchema: { comandos: z.array(z.object({ op: z.string() }).passthrough()).describe("Lista de comandos") },
}, async ({ comandos }) => {
  try {
    const out = await ask("run", { cmds: comandos });
    return text(out.map((r, i) => `${i + 1}. ${comandos[i].op}: ${r}`).join("\n"));
  } catch (e) { return fail(e); }
});

mcp.registerTool("ver_tela", {
  title: "Ver tela",
  description: "Devolve uma imagem PNG de como o desenho está agora (todas as camadas visíveis). Use depois de cada etapa para conferir.",
  inputSchema: { tamanho: z.number().int().min(128).max(1080).optional().describe("Lado da imagem em px (padrão 768)") },
}, async ({ tamanho }) => {
  try {
    const url = await ask("look", { size: tamanho || 768 });
    return { content: [{ type: "image", data: url.split(",")[1], mimeType: "image/png" }] };
  } catch (e) { return fail(e); }
});

mcp.registerTool("info", {
  title: "Informações do canvas",
  description: "Mostra tamanho do canvas, camadas e qual camada está selecionada.",
  inputSchema: {},
}, async () => {
  try { return text(JSON.stringify(await ask("info"), null, 1)); } catch (e) { return fail(e); }
});

return mcp;
}

// MCP por HTTP (Streamable HTTP, sem sessão): usado pelo Buddy e por outros apps
async function handleMcp(req, res) {
  if (TOKEN && req.headers.authorization !== "Bearer " + TOKEN) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Token inválido" }, id: null }));
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json", Allow: "POST" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Use POST" }, id: null }));
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body;
  try { body = JSON.parse(raw); } catch {
    res.writeHead(400); res.end(); return;
  }
  const mcp = buildMcp();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close(); mcp.close(); });
  try {
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    log("erro MCP:", e.message);
    if (!res.headersSent) { res.writeHead(500); res.end(); }
  }
}

// MCP por stdio: para o Claude Code de terminal (node server.mjs --stdio)
if (STDIO) { await buildMcp().connect(new StdioServerTransport()); log("MCP stdio pronto"); }
