# ADR 0002: Enforced dependency direction

Status: accepted  
Date: 2026-09-01

## Decision

`domain` is pure TypeScript and imports no application, infrastructure, delivery, Bun, React, or protocol code. `application` depends on domain and typed ports. Infrastructure implements ports. CLI, HTTP, MCP, and React are delivery adapters. Runtime schemas and shared wire types live in `contracts`; contracts must not import adapters.

An automated repository check enforces allowed workspace imports. UI, CLI, HTTP, and MCP call shared application use cases; they never parse Zepp payloads or issue storage queries independently.

