# Ateliê do Claude

App de desenho com servidor MCP: dá ao Claude "mãos" (`desenhar`) e "olhos" (`ver_tela`).

- `server.mjs`: servidor pronto (arquivo único, sem dependências). Serve o app em `/` e o MCP em `/mcp`.
- `index.html`: o app de desenho.
- `src/server.js`: código-fonte do servidor.

## Rodar no Render
- Build Command: `npm install` · Start Command: `npm start`
- Variável de ambiente `ATELIE_TOKEN`: senha que protege o `/mcp` e a conexão da página.

Abra `https://SEU-ENDERECO/#k=SENHA` e conecte o cliente MCP em `https://SEU-ENDERECO/mcp` com a mesma senha como chave.

## Ferramentas MCP
`desenhar`, `ver_tela`, `info`.
