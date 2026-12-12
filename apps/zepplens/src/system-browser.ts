import { CliError } from "./cli";

export function systemBrowserCommand(platform: NodeJS.Platform, url: string): string[] {
  if (platform === "darwin") return ["open", url];
  if (platform === "linux") return ["xdg-open", url];
  if (platform === "win32") {
    return ["rundll32.exe", "url.dll,FileProtocolHandler", url];
  }
  throw new CliError(`System browser launch is unsupported on ${platform}`);
}

export async function openSystemBrowser(url: string): Promise<void> {
  const child = Bun.spawn({
    cmd: systemBrowserCommand(process.platform, url),
    stderr: "ignore",
    stdin: "ignore",
    stdout: "ignore",
  });
  if ((await child.exited) !== 0) {
    throw new CliError("The system browser could not be opened");
  }
}
