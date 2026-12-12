export const releaseTargets = [
  { artifact: "zepplens-darwin-arm64", target: "bun-darwin-arm64" },
  { artifact: "zepplens-linux-x64", target: "bun-linux-x64-baseline" },
  { artifact: "zepplens-windows-x64.exe", target: "bun-windows-x64-baseline" },
] as const satisfies readonly {
  artifact: string;
  target: Bun.Build.CompileTarget;
}[];

export function nativeReleaseTarget(platform: string, architecture: string) {
  const artifact =
    platform === "darwin" && architecture === "arm64"
      ? "zepplens-darwin-arm64"
      : platform === "linux" && architecture === "x64"
        ? "zepplens-linux-x64"
        : platform === "win32" && architecture === "x64"
          ? "zepplens-windows-x64.exe"
          : undefined;
  return releaseTargets.find((release) => release.artifact === artifact);
}
