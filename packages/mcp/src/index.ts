import type { Readable } from "node:stream";
import {
  type StdioServerHandle,
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import type { HealthCoverageReadModel, HealthReadModel } from "@zepplens/application";
import { createZeppLensMcpServer } from "./server";

export { createZeppLensMcpServer } from "./server";

export function startZeppLensMcpStdio(
  query: HealthReadModel & HealthCoverageReadModel,
  onError: () => void,
  input: Readable = process.stdin,
): StdioServerHandle {
  return serveStdio(() => createZeppLensMcpServer(query), {
    onerror: onError,
    transport: new StdioServerTransport(input, process.stdout),
  });
}
