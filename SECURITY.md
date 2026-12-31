# Security Policy

## Security Model

CodeGraph Sentinel is designed as a **local-first, read-only analysis tool**:

- **No source mutation:** the indexer, MCP server, HTTP/SSE viewer, syntax gate, and lifecycle hooks never modify repository source files.
- **No mandatory network transmission:** source code and graph indices stay locally inside `<workspace>/.codegraph/graph.sqlite` (or `CODEGRAPH_DATA_DIR`). Outbound HTTP requests occur only when the user explicitly configures an external AI provider in **Settings** and invokes **AI Chat**.
- **Read-only SQL console:** `/api/query` accepts only `SELECT`, `WITH`, `PRAGMA`, and `EXPLAIN`, and rejects mutating statements (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `CREATE`, `REPLACE`, `ATTACH`, `DETACH`, `VACUUM`, `REINDEX`).
- **No shell interpolation in analysis commands:** PHP/Python tokenizers, Git history queries, and syntax checks (`php -l`, `node --check`, `py_compile`) execute via `execFileSync` with explicit argument arrays and timeouts.
- **Localhost binding:** the standalone live viewer binds strictly to `127.0.0.1`.

## Reporting a Vulnerability

If you discover a security vulnerability, please do not open a public issue with exploit details. Instead, report it privately via:

- GitHub Security Advisories: https://github.com/whatisup223/codegraph-sentinel/security/advisories/new
- Direct contact: https://github.com/whatisup223
