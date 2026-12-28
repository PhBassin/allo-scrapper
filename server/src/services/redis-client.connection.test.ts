/**
 * `RedisClient.isAvailable` and `runScript` against the real ioredis: a down Redis does not
 * make its commands fail, they wait in its offline queue. The server side is a
 * bare TCP server speaking just enough of the protocol to be connected to.
 */
import { describe, it, expect, afterEach } from 'vitest';
import net, { type AddressInfo } from 'net';
import type Redis from 'ioredis';
import { RedisClient } from './redis-client.js';

class FakeRedis {
  readonly commands: string[] = [];
  answering = true;
  private sockets = new Set<net.Socket>();
  private server = net.createServer((socket) => {
    this.sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('data', (data) => {
      // One RESP array per command: `*<n>\r\n$<len>\r\n<name>\r\n…`
      for (const [, name] of data.toString().matchAll(/\*\d+\r\n\$\d+\r\n(\w+)\r\n/g)) {
        this.commands.push(name.toLowerCase());
        if (!this.answering) continue;
        socket.write(name.toLowerCase() === 'info' ? '$9\r\nloading:0\r\n' : '+PONG\r\n');
      }
    });
  });

  async start(port = 0): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}

describe('RedisClient availability (real ioredis)', () => {
  const redis: FakeRedis[] = [];
  const connections: Redis[] = [];

  function fakeRedis(): FakeRedis {
    const server = new FakeRedis();
    redis.push(server);
    return server;
  }

  function connect(port: number): { client: RedisClient; publisher: Redis } {
    const client = new RedisClient(`redis://127.0.0.1:${port}`);
    const { publisher, subscriber } = client as unknown as { publisher: Redis; subscriber: Redis };
    for (const connection of [publisher, subscriber]) {
      connection.on('error', () => {});
      connections.push(connection);
    }
    return { client, publisher };
  }

  async function ready(publisher: Redis): Promise<void> {
    if (publisher.status !== 'ready') await new Promise<void>((resolve) => publisher.once('ready', () => resolve()));
  }

  afterEach(async () => {
    for (const connection of connections.splice(0)) connection.disconnect();
    for (const server of redis.splice(0)) await server.stop();
  });

  it('is available on a client still making its first connection', async () => {
    const { client, publisher } = connect(await fakeRedis().start());

    expect(publisher.status).toBe('connecting');
    expect(await client.isAvailable()).toBe(true);
  });

  it('is unavailable, within the time limit, when nothing listens', async () => {
    const server = fakeRedis();
    const port = await server.start();
    await server.stop();
    const { client, publisher } = connect(port);

    const startedAt = Date.now();
    expect(await client.isAvailable(200)).toBe(false);

    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(publisher.status).not.toBe('ready');
  });

  it('is unavailable once Redis stops, and available again when it is back', async () => {
    const server = fakeRedis();
    const port = await server.start();
    const { client, publisher } = connect(port);
    await ready(publisher);

    await server.stop();
    expect(await client.isAvailable(200)).toBe(false);

    await fakeRedis().start(port);
    expect(await client.isAvailable(4_000)).toBe(true);
  });

  it('is unavailable when Redis is connected but no longer answers', async () => {
    const server = fakeRedis();
    const { client, publisher } = connect(await server.start());
    await ready(publisher);
    server.answering = false;

    expect(await client.isAvailable(200)).toBe(false);
    expect(publisher.status).toBe('ready');
  });

  it('runs a script on a ready connection', async () => {
    const server = fakeRedis();
    const { client, publisher } = connect(await server.start());
    await ready(publisher);

    expect(await client.runScript('return 1', ['key'], [1])).toBe('PONG');
    expect(server.commands).toContain('eval');
  });

  it('refuses a script at once, and never sends it later, when Redis is not ready', async () => {
    const server = fakeRedis();
    const port = await server.start();
    const { client, publisher } = connect(port);
    expect(publisher.status).toBe('connecting');

    const outcome = client.runScript('return 1', ['key'], [1]).then(
      () => 'ran',
      (error: Error) => error.message
    );

    await ready(publisher);
    expect(await outcome).toBe('Redis is not ready');
    expect(server.commands).not.toContain('eval');
  });
});
