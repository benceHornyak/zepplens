# ADR 0001: One CLI with localhost web and stdio MCP

Status: accepted  
Date: 2026-09-01

## Decision

Ship one Bun-compiled `zepplens` executable. Human interaction uses commands and the system browser. `zepplens serve` hosts the embedded React application and typed API on loopback. `zepplens mcp` speaks only stdio. No hosted service, desktop shell, embedded WebView, tray process, Tauri, Electron, or Rust toolchain is part of the product.

## Consequences

The CLI composition root owns process lifecycle only and delegates to application use cases. Browser launch is optional and failure does not expose a LAN listener. Static assets and immutable migrations are compiled into the executable; writable data remains in platform application-data directories.

