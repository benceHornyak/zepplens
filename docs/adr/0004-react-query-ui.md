# ADR 0004: React and TanStack Query browser UI

Status: accepted  
Date: 2026-09-01

## Decision

Use React for presentation and TanStack Query for HTTP server state, request lifecycle, polling, retry, invalidation, and deduplication. Keep ephemeral interaction state inside components. Do not introduce a global client-state store without a demonstrated requirement.

Use an offline system-font stack and semantic design tokens. Charts must render gaps as gaps, state units/time zones, and provide non-visual summaries. The UI is responsive, keyboard accessible, reduced-motion aware, and supports light/dark themes.

