import type { Readable } from "node:stream";
import {
  type StdioServerHandle,
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import {
  createZeppLensMcpServer,
  type ZeppLensArchive,
  type ZeppLensArchiveResolver,
} from "./server";

export {
  createZeppLensMcpServer,
  noArchiveMessage,
  type ZeppLensArchive,
  type ZeppLensArchiveResolver,
} from "./server";

export function startZeppLensMcpStdio(
  archive: ZeppLensArchive | ZeppLensArchiveResolver,
  onError: () => void,
  input: Readable = process.stdin,
): StdioServerHandle {
  return serveStdio(() => createZeppLensMcpServer(archive), {
    onerror: onError,
    transport: new StdioServerTransport(input, process.stdout),
  });
}
