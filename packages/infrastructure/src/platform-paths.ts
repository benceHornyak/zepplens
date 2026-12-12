import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export interface PlatformPathOptions {
  env: Readonly<Record<string, string | undefined>>;
  homeDirectory: string;
  platform: NodeJS.Platform;
}

export interface ApplicationDataPaths {
  authLock: string;
  authMetadata: string;
  backupDirectory: string;
  database: string;
  databaseLock: string;
  exportDirectory: string;
  root: string;
}

export function applicationDataPaths(options: PlatformPathOptions): ApplicationDataPaths {
  const path = options.platform === "win32" ? win32 : posix;
  const root = applicationDataRoot(options);
  return {
    authLock: path.join(root, "auth.lock"),
    authMetadata: path.join(root, "auth.json"),
    backupDirectory: path.join(root, "backups"),
    database: path.join(root, "zepplens.sqlite3"),
    databaseLock: path.join(root, "database.lock"),
    exportDirectory: path.join(root, "exports"),
    root,
  };
}

export function authMetadataPath(options: PlatformPathOptions): string {
  return applicationDataPaths(options).authMetadata;
}

function applicationDataRoot(options: PlatformPathOptions): string {
  if (options.platform === "win32") {
    const localAppData = options.env.LOCALAPPDATA;
    if (!localAppData) throw new Error("LOCALAPPDATA is unavailable");
    return win32.join(localAppData, "ZeppLens");
  }
  if (options.platform === "darwin") {
    return posix.join(options.homeDirectory, "Library", "Application Support", "ZeppLens");
  }

  const dataDirectory =
    options.env.XDG_DATA_HOME || posix.join(options.homeDirectory, ".local", "share");
  return posix.join(dataDirectory, "zepplens");
}

export function currentAuthMetadataPath(): string {
  return currentApplicationDataPaths().authMetadata;
}

export function currentApplicationDataPaths(): ApplicationDataPaths {
  return applicationDataPaths({
    env: process.env,
    homeDirectory: homedir(),
    platform: process.platform,
  });
}
