import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkConnectionHost, connectionUrl } from '../src/admin.js';
import { checkBaseUrl } from '../src/ai/settings.js';
import { setPluginKinds } from '../src/connectors/kinds.js';
import { appUrl } from '../src/apps/apps.js';
import { checkAddress, checkHost, outboundFetch, outboundLookup, privateAddress, reservedAddress, reservedHost, setOutboundPolicy, textWithin } from '../src/outbound.js';

/**
 * Addresses people set never reach the machine's metadata service (its cloud
 * credentials): not as written, not in another form of the same address, not
 * by a name, and not through a redirect. Private networks and this machine
 * stay reachable: databases and local model servers live there.
 */

describe('addresses reserved for the machine itself', () => {
  it('knows the metadata services in every form of their address', () => {
    for (const a of [
      '169.254.169.254',
      '169.254.0.1',
      '100.100.100.200',
      '168.63.129.16',
      '192.0.0.192',
      'fe80::1',
      'FE80::abcd%eth0',
      'fd00:ec2::254',
      'fd20:ce::254',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '64:ff9b::a9fe:a9fe',
      '[::ffff:a9fe:a9fe]',
    ]) {
      expect(reservedAddress(a), a).toBe(true);
    }
    for (const a of ['127.0.0.1', '10.0.0.5', '192.168.1.10', '172.16.0.1', '::1', '8.8.8.8', '::ffff:10.0.0.5', '2001:db8::1', 'not-an-ip']) {
      expect(reservedAddress(a), a).toBe(false);
    }
    expect(reservedHost('metadata.google.internal')).toBe(true);
    expect(reservedHost('METADATA.google.internal.')).toBe(true);
    expect(reservedHost('db.internal')).toBe(false);
  });

  it('reads addresses as the browser’s URL parser writes them: decimal, hexadecimal and IPv6 forms are the same place', () => {
    for (const written of ['http://2852039166/', 'http://0xa9.0xfe.0xa9.0xfe/', 'http://[::ffff:169.254.169.254]/', 'http://169.254.169.254.:80/']) {
      expect(reservedHost(new URL(written).hostname), written).toBe(true);
    }
  });

  it('refuses them where people set addresses: a database, an application, a model’s API', async () => {
    expect(() => connectionUrl('http://[::ffff:169.254.169.254]:8123')).toThrow(/reserved for the machine itself/);
    // Database schemes keep the numeric forms the web's parser rewrites; drivers resolve them all the same.
    expect(() => connectionUrl('postgres://2852039166:5432/sales')).toThrow(/reserved for the machine itself/);
    expect(() => connectionUrl('mysql://169.254.43518:3306')).toThrow(/reserved for the machine itself/);
    expect(() => connectionUrl('postgres://0251.0376.0251.0376:5432/sales')).toThrow(/reserved for the machine itself/);
    expect(() => appUrl('http://169.254.169.254/latest/meta-data/')).toThrow(/reserved for the machine itself/);
    expect(() => appUrl('https://metadata.google.internal/computeMetadata/v1/')).toThrow(/reserved for the machine itself/);
    expect(() => checkBaseUrl('http://[fd00:ec2::254]/v1')).toThrow(/reserved for the machine itself/);
    // This machine and private networks are fine.
    expect(connectionUrl('http://127.0.0.1:8123')).toBe('http://127.0.0.1:8123');
    expect(appUrl('http://10.0.0.5:3000/mcp')).toBe('http://10.0.0.5:3000/mcp');
    expect(checkBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434/v1');
    // A name is checked by what it resolves to; an address that names an account, not a server, is not looked up.
    await expect(checkConnectionHost('http://localhost:8123')).resolves.toBeUndefined();
    await expect(checkConnectionHost('bigquery://my-project')).resolves.toBeUndefined();
    // A plugin's kind that reaches a server (it names a port) is checked whatever its scheme.
    setPluginKinds([
      { kind: 'netdb', title: 'Net', description: '', schemes: ['netdb'], example: 'netdb://host', sql: 'postgres', placeholder: '$1', credentials: true, port: 7000, plugin: 'netdb' },
    ]);
    try {
      await expect(checkConnectionHost('netdb://metadata.google.internal/sales')).rejects.toThrow(/reserved for the machine itself/);
    } finally {
      setPluginKinds([]);
    }
    await expect(checkHost('localhost')).resolves.toBeUndefined();
    await expect(checkHost('169.254.169.254')).rejects.toThrow(/reserved/);
  });
});

describe('requests to addresses people set', () => {
  let server: Server;
  let base = '';
  const seen: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers['authorization'] ?? ''}`);
      const to = (where: string, status = 302) => {
        res.writeHead(status, { location: where });
        res.end();
      };
      if (req.url === '/to-metadata') return to('http://169.254.169.254/latest/meta-data/iam/security-credentials/');
      if (req.url === '/to-mapped') return to('http://[::ffff:a9fe:a9fe]/');
      if (req.url === '/hop') return to('/end', 307);
      if (req.url === '/see-other') return to('/end', 303);
      if (req.url === '/loop') return to('/loop');
      // More than it says: no content-length, sent in pieces.
      if (req.url === '/endless') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        let sent = 0;
        const more = (): void => {
          while (sent < 64) {
            sent++;
            if (!res.write('x'.repeat(16_384))) return void res.once('drain', more);
          }
          res.end();
        };
        return more();
      }
      if (req.url === '/declared') {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5000000' });
        return res.end();
      }
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => res.end(JSON.stringify({ method: req.method, body })));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('reads a body no further than a size, whatever its content-length says', async () => {
    expect(await textWithin(await outboundFetch(`${base}/end`), 1_000)).toBe('{"method":"GET","body":""}');
    expect(await textWithin(await outboundFetch(`${base}/endless`), 100_000)).toBeNull();
    expect(await textWithin(await outboundFetch(`${base}/endless`), 2_000_000)).toHaveLength(64 * 16_384);
    expect(await textWithin(await outboundFetch(`${base}/declared`), 1_000)).toBeNull();
  });

  it('sends no credential to another site a redirect leads to, whatever header carries it', async () => {
    const heard: Record<string, string | undefined>[] = [];
    const other = createServer((req, res) => {
      heard.push({ authorization: req.headers['authorization'], 'api-key': req.headers['api-key'] as string | undefined, 'x-goog-api-key': req.headers['x-goog-api-key'] as string | undefined, 'content-type': req.headers['content-type'] });
      res.end('{}');
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const to = `http://127.0.0.1:${(other.address() as AddressInfo).port}/end`;
    const first = createServer((_req, res) => {
      res.writeHead(307, { location: to });
      res.end();
    });
    await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve));
    try {
      await outboundFetch(`http://127.0.0.1:${(first.address() as AddressInfo).port}/start`, {
        method: 'POST',
        body: '{}',
        headers: { authorization: 'Bearer k', 'api-key': 'azure-key', 'x-goog-api-key': 'g-key', 'content-type': 'application/json' },
      });
      expect(heard).toEqual([{ authorization: undefined, 'api-key': undefined, 'x-goog-api-key': undefined, 'content-type': 'application/json' }]);
    } finally {
      await new Promise<void>((resolve) => first.close(() => resolve()));
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  it('refuses a redirect to the metadata service, in any form, before connecting to it', async () => {
    await expect(outboundFetch(`${base}/to-metadata`)).rejects.toThrow(/reserved for the machine itself/);
    await expect(outboundFetch(`${base}/to-mapped`)).rejects.toThrow(/reserved for the machine itself/);
    await expect(outboundFetch('http://169.254.169.254/')).rejects.toThrow(/reserved for the machine itself/);
  });

  it('follows other redirects as fetch does: the body again on a 307, a GET after a 303, at most five', async () => {
    const kept = await outboundFetch(`${base}/hop`, { method: 'POST', body: '{"a":1}', headers: { authorization: 'Bearer k', 'content-type': 'application/json' } });
    expect(await kept.json()).toEqual({ method: 'POST', body: '{"a":1}' });
    expect(seen.filter((s) => s.startsWith('POST /end')).at(-1)).toBe('POST /end Bearer k');
    const got = await outboundFetch(`${base}/see-other`, { method: 'POST', body: 'x' });
    expect(await got.json()).toEqual({ method: 'GET', body: '' });
    await expect(outboundFetch(`${base}/loop`)).rejects.toThrow(/too many redirects/);
    // Asked not to follow, it does not.
    expect((await outboundFetch(`${base}/hop`, { redirect: 'manual' })).status).toBe(307);
    await expect(outboundFetch(`${base}/to-metadata`, { redirect: 'error' })).rejects.toThrow();
  });

  it('answers as fetch does, with the address it ended at', async () => {
    const res = await outboundFetch(`${base}/hop`);
    expect(res).toBeInstanceOf(Response);
    expect(res.url).toBe(`${base}/end`);
  });

  it('checks the addresses a name resolves to again when the connection opens', async () => {
    const lookup = (name: string) =>
      new Promise<{ code?: string; addresses?: unknown }>((resolve) =>
        outboundLookup(name, { all: true }, ((err: NodeJS.ErrnoException | null, addresses: unknown) => resolve(err ? { code: err.code } : { addresses })) as never),
      );
    expect((await lookup('localhost')).addresses).toEqual(expect.arrayContaining([expect.objectContaining({ address: expect.any(String) })]));
    // By name, to this machine: the request connects to the address the lookup checked.
    const port = (server.address() as AddressInfo).port;
    expect((await outboundFetch(`http://localhost:${port}/end`)).status).toBe(200);
    setOutboundPolicy({ privateNetworks: false });
    try {
      expect((await lookup('localhost')).code).toBe('EADDRNOTALLOWED');
    } finally {
      setOutboundPolicy({ privateNetworks: true });
    }
  });

  it('closes this machine and private networks to requests over HTTP when the installation says so, not to databases', async () => {
    setOutboundPolicy({ privateNetworks: false });
    try {
      for (const a of ['10.0.0.5', '172.20.1.1', '192.168.1.10', '127.0.0.1', '100.64.0.1', '0.0.0.0', '::1', 'fd12:3456::1', '::ffff:10.0.0.5']) expect(privateAddress(a), a).toBe(true);
      for (const a of ['8.8.8.8', '172.32.0.1', '2001:db8::1']) expect(privateAddress(a), a).toBe(false);
      await expect(outboundFetch(`${base}/end`)).rejects.toThrow(/private network/);
      await expect(outboundFetch(`http://localhost:${(server.address() as AddressInfo).port}/end`)).rejects.toThrow(/private network/);
      await expect(checkAddress('http://10.0.0.5:8080/mcp')).rejects.toThrow(/private network/);
      // A database's address is not a request over HTTP: private networks stay reachable for it.
      await expect(checkHost('10.0.0.5')).resolves.toBeUndefined();
      await expect(checkConnectionHost('postgres://10.0.0.5:5432/sales')).resolves.toBeUndefined();
    } finally {
      setOutboundPolicy({ privateNetworks: true });
    }
    expect((await outboundFetch(`${base}/end`)).status).toBe(200);
  });
});
