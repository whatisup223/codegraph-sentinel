# Contributing to CodeGraph Sentinel

Thank you for helping improve **CodeGraph Sentinel**!

## Development Workflow

```bash
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

## Adding or Improving a Language Parser

1. Add or update the language configuration in `src/indexer/languages.ts`.
2. Return the unified `ParseResult` shape (`symbols`, `imports`, `relations`, `apiCalls`, `dbQueries`).
3. Ensure `targetOwner` is populated when a receiver type is known locally, and keep `language` accurate on every symbol so cross-language edge isolation remains intact.
4. Add regression assertions in `tests/run-tests.mjs`.
5. Run `npm run typecheck && npm run build && npm run bundle && npm test`.

## Guidelines

- Keep the project **local-first** with zero mandatory cloud services.
- Avoid native C++ addons so Windows/macOS/Linux installs stay fast and reliable.
- Maintain clean bilingual documentation (`README.md` and `README.ar.md`) for major feature changes.
- Preserve existing copyright notices and `PolyForm-Noncommercial-1.0.0` license terms.
