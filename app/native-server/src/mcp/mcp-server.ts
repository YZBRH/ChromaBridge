import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { MCP_SERVER_INSTRUCTIONS, setupTools } from './register-tools';
import { PRODUCT_DISPLAY_VERSION } from '../constant';

/**
 * Create a fresh MCP server instance.
 *
 * The SDK allows a Server to be connected to exactly one transport, so every
 * MCP session (HTTP, SSE or stdio proxy client) needs its own instance.
 */
export const createMcpServer = (): Server => {
  const server = new Server(
    {
      name: 'ChromaBridgeServer',
      version: PRODUCT_DISPLAY_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
  );

  setupTools(server);
  return server;
};

/**
 * @deprecated Use createMcpServer() per transport instead.
 */
let sharedServer: Server | null = null;
export const getMcpServer = (): Server => {
  if (!sharedServer) sharedServer = createMcpServer();
  return sharedServer;
};
