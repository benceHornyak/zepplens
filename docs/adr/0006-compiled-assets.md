# ADR 0006: Compiled web assets and external user data

Status: accepted  
Date: 2026-09-01

## Decision

Build the React app through Bun's HTML/full-stack bundler and compile immutable hashed assets and migration resources into the executable. Do not rely on a CDN or separately installed asset directory at runtime.

Configuration, SQLite databases, credentials, backups, exports, and logs remain outside the executable in platform-appropriate application-data directories. The compiled binary must never capture a developer or user's live database or secrets.

