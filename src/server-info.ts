import { readFileSync } from 'node:fs';

/** The version in package.json, one folder up from src/ and from dist/ alike. */
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** The platform's name and version, as its MCP server and its MCP clients introduce themselves. */
export const SERVER_INFO = { name: 'statzy', version };
