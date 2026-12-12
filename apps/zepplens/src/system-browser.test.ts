import { describe, expect, test } from "bun:test";
import { systemBrowserCommand } from "./system-browser";

describe("systemBrowserCommand", () => {
  test("uses shell-free platform launchers", () => {
    const url = "http://127.0.0.1:54321/login/random-state";
    expect(systemBrowserCommand("darwin", url)).toEqual(["open", url]);
    expect(systemBrowserCommand("linux", url)).toEqual(["xdg-open", url]);
    expect(systemBrowserCommand("win32", url)).toEqual([
      "rundll32.exe",
      "url.dll,FileProtocolHandler",
      url,
    ]);
  });

  test("rejects unsupported platforms", () => {
    expect(() => systemBrowserCommand("aix", "http://127.0.0.1/")).toThrow(
      "System browser launch is unsupported",
    );
  });
});
