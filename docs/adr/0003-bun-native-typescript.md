# ADR 0003: Bun-native TypeScript monorepo

Status: accepted  
Date: 2026-09-01

## Decision

Use Bun workspaces, `bun:test`, `Bun.serve`, Bun HTML bundling, `bun:sqlite`, Web APIs, and `bun build --compile`. Pin stable Bun 1.4.0 in `.bun-version` and `packageManager`, commit `bun.lock`, and use frozen installs in CI.

Do not add Cargo/Rust, Node-only runtime assumptions, npm/pnpm/Yarn lockfiles, Vite/Webpack/esbuild, or another installed runtime for release users. Third-party dependencies require a concrete missing native capability or are named product requirements (React and TanStack Query).
