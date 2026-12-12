import { describe, expect, test } from "bun:test";
import { findBoundaryViolations } from "../check-boundaries";

describe("dependency boundary checker", () => {
  test("allows domain-local and platform-neutral imports", () => {
    expect(
      findBoundaryViolations([
        { path: "packages/domain/src/value.ts", source: 'import { x } from "./x";' },
      ]),
    ).toEqual([]);
  });

  test("allows bun:test only in test modules", () => {
    expect(
      findBoundaryViolations([
        {
          path: "packages/application/src/use-case.test.ts",
          source: 'import { test } from "bun:test";',
        },
      ]),
    ).toEqual([]);
  });

  test("rejects adapter imports from domain", () => {
    expect(
      findBoundaryViolations([
        {
          path: "packages/domain/src/value.ts",
          source: 'import { db } from "@zepplens/infrastructure";',
        },
      ]),
    ).toEqual(["packages/domain/src/value.ts: domain cannot import @zepplens/infrastructure"]);
  });

  test("rejects Bun and React imports from domain", () => {
    expect(
      findBoundaryViolations([
        {
          path: "packages/domain/src/value.ts",
          source: 'import { Database } from "bun:sqlite";\nimport React from "react";',
        },
      ]),
    ).toEqual([
      "packages/domain/src/value.ts: domain cannot import bun:sqlite",
      "packages/domain/src/value.ts: domain cannot import react",
    ]);
  });

  test("rejects infrastructure imports from application", () => {
    expect(
      findBoundaryViolations([
        {
          path: "packages/application/src/use-case.ts",
          source: 'import { db } from "@zepplens/infrastructure";',
        },
      ]),
    ).toEqual([
      "packages/application/src/use-case.ts: application cannot import @zepplens/infrastructure",
    ]);
  });

  test("rejects framework imports from application", () => {
    expect(
      findBoundaryViolations([
        {
          path: "packages/application/src/use-case.ts",
          source: 'import React from "react";',
        },
      ]),
    ).toEqual(["packages/application/src/use-case.ts: application cannot import react"]);
  });
});
