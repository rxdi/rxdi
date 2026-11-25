import { NatsClientService } from './nats-client.service';
import { NatsLoggerService } from './nats-logger.service';

const encoder = new TextEncoder();

interface FakeMsg {
  data: Uint8Array;
  reply?: string;
}

class FakeSubscription implements AsyncIterable<FakeMsg> {
  readonly channel: string;
  private queue: FakeMsg[] = [];
  private waiters: ((r: IteratorResult<FakeMsg>) => void)[] = [];
  private ended = false;

  constructor(channel: string) {
    this.channel = channel;
  }

  push(msg: FakeMsg): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: msg, done: false });
    } else {
      this.queue.push(msg);
    }
  }

  unsubscribe(): void {
    this.ended = true;
    while (this.waiters.length) {
      this.waiters.shift()!({ value: undefined as any, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<FakeMsg> {
    return {
      next: (): Promise<IteratorResult<FakeMsg>> => {
        if (this.queue.length) {
          return Promise.resolve({ value: this.queue.shift()!, done: false });
        }
        if (this.ended) {
          return Promise.resolve({ value: undefined as any, done: true });
        }
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

class FakeConnection {
  subs: FakeSubscription[] = [];
  published: { channel: string; message: string }[] = [];
  private closedResolvers: ((err?: Error) => void)[] = [];

  subscribe(channel: string): FakeSubscription {
    const sub = new FakeSubscription(channel);
    this.subs.push(sub);
    return sub;
  }

  publish(channel: string, message: string): void {
    this.published.push({ channel, message });
  }

  closed(): Promise<void | Error> {
    return new Promise((resolve) => this.closedResolvers.push(resolve as any));
  }

  async close(): Promise<void> {
    this.die();
  }

  /** Simulates the connection dying on its own (fatal error / evicted / exhausted reconnects). */
  die(err?: Error): void {
    for (const sub of this.subs) sub.unsubscribe();
    const resolvers = this.closedResolvers;
    this.closedResolvers = [];
    for (const resolve of resolvers) resolve(err);
  }

  findSub(channel: string): FakeSubscription {
    const sub = [...this.subs].reverse().find((s) => s.channel === channel);
    if (!sub) throw new Error(`no subscription for ${channel}`);
    return sub;
  }
}

const connections: FakeConnection[] = [];

jest.mock('@nats-io/transport-node', () => ({
  connect: jest.fn(),
}));

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor: condition not met before timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeService(): NatsClientService {
  return new NatsClientService(
    { servers: ['nats://localhost:4222'], reconnectTimeWait: 10 } as any,
    new NatsLoggerService(false),
  );
}

describe('NatsClientService reconnect behaviour', () => {
  beforeEach(() => {
    connections.length = 0;
    const { connect } = require('@nats-io/transport-node');
    (connect as jest.Mock).mockClear();
    (connect as jest.Mock).mockImplementation(async () => {
      const conn = new FakeConnection();
      connections.push(conn);
      return conn;
    });
  });

  it('re-establishes request handlers against a new connection after the old one dies unexpectedly', async () => {
    const service = makeService();
    await service.connect();
    expect(service.isReady()).toBe(true);
    expect(connections).toHaveLength(1);

    const results: any[] = [];
    await service.subscribeRequestHandler('card-game-engine.create-match-with-bot', async (data) => {
      results.push(data);
      return { ok: true };
    });

    const firstConn = connections[0];
    const firstSub = firstConn.findSub('card-game-engine.create-match-with-bot');
    firstSub.push({ data: encoder.encode(JSON.stringify({ n: 1 })), reply: 'reply.1' });
    await waitFor(() => results.length === 1);
    await waitFor(() => firstConn.published.length === 1);
    expect(JSON.parse(firstConn.published[0].message)).toEqual({ ok: true });

    // Simulate the connection dying for good (fatal error), the exact
    // scenario from the "Connection is closed." bug report — no restart
    // should be required to recover.
    firstConn.die(new Error('Connection is closed.'));

    await waitFor(() => connections.length === 2, 5000);
    await waitFor(() => service.isReady(), 5000);

    const secondConn = connections[1];
    const secondSub = secondConn.findSub('card-game-engine.create-match-with-bot');
    secondSub.push({ data: encoder.encode(JSON.stringify({ n: 2 })), reply: 'reply.2' });
    await waitFor(() => results.length === 2);
    expect(results).toEqual([{ n: 1 }, { n: 2 }]);
    await waitFor(() => secondConn.published.length === 1);
    expect(JSON.parse(secondConn.published[0].message)).toEqual({ ok: true });
  }, 10000);

  it('re-establishes plain subscriptions after reconnect', async () => {
    const service = makeService();
    await service.connect();

    const received: any[] = [];
    await service.subscribe('some.topic', (msg) => {
      received.push(msg);
    });

    const firstConn = connections[0];
    firstConn.die(new Error('boom'));

    await waitFor(() => connections.length === 2, 5000);
    await waitFor(() => service.isReady(), 5000);

    const secondSub = connections[1].findSub('some.topic');
    secondSub.push({ data: encoder.encode(JSON.stringify({ hello: 'world' })) });
    await waitFor(() => received.length === 1);
    expect(received[0]).toEqual({ hello: 'world' });
  }, 10000);

  it('keeps retrying the FIRST connect until the server is reachable (boot before NATS)', async () => {
    const { connect } = require('@nats-io/transport-node');
    let attempts = 0;
    (connect as jest.Mock).mockImplementation(async () => {
      attempts++;
      if (attempts <= 3) {
        throw new Error('connect ECONNREFUSED 10.101.131.69:4222');
      }
      const conn = new FakeConnection();
      connections.push(conn);
      return conn;
    });

    const service = makeService();
    let resolved = false;
    void service.waitForConnection().then(() => (resolved = true));
    service.OnInit();

    await waitFor(() => service.isReady(), 5000);
    await waitFor(() => resolved, 1000);
    expect(attempts).toBe(4);
    expect(connections).toHaveLength(1);
  }, 10000);

  it('does not attempt to reconnect after an explicit close()', async () => {
    const service = makeService();
    await service.connect();
    expect(connections).toHaveLength(1);

    await service.close();
    expect(service.isReady()).toBe(false);

    // Give the (absent) reconnect loop a chance to have kicked in if the
    // closing flag were not respected.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(connections).toHaveLength(1);
    expect(service.isReady()).toBe(false);
  });
});

describe('NatsClientService request handler concurrency', () => {
  beforeEach(() => {
    connections.length = 0;
    const { connect } = require('@nats-io/transport-node');
    (connect as jest.Mock).mockClear();
    (connect as jest.Mock).mockImplementation(async () => {
      const conn = new FakeConnection();
      connections.push(conn);
      return conn;
    });
  });

  /** A handler whose every call stays pending until the test releases it. */
  function gatedHandler() {
    const started: number[] = [];
    const release = new Map<number, () => void>();
    let active = 0;
    let maxActive = 0;
    const handler = async (data: { n: number }) => {
      started.push(data.n);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => release.set(data.n, resolve));
      active--;
      return { n: data.n };
    };
    return { handler, started, release, maxActive: () => maxActive };
  }
  const send = (conn: FakeConnection, channel: string, n: number) =>
    conn.findSub(channel).push({ data: encoder.encode(JSON.stringify({ n })), reply: `inbox.${n}` });
  const replies = (conn: FakeConnection) => conn.published.map((p) => p.channel);

  it('serves one request at a time by default (the next waits for the previous to settle)', async () => {
    const service = makeService();
    await service.connect();
    const g = gatedHandler();
    await service.subscribeRequestHandler('serial', g.handler);
    for (const n of [1, 2, 3]) send(connections[0], 'serial', n);

    await waitFor(() => g.started.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(g.started).toEqual([1]);

    g.release.get(1)!();
    await waitFor(() => g.started.length === 2);
    g.release.get(2)!();
    await waitFor(() => g.started.length === 3);
    g.release.get(3)!();
    await waitFor(() => connections[0].published.length === 3);
    expect(replies(connections[0])).toEqual(['inbox.1', 'inbox.2', 'inbox.3']);
    expect(g.maxActive()).toBe(1);
    await service.close();
  });

  it('with concurrency a slow request no longer blocks the ones behind it, and replies follow completion', async () => {
    const service = makeService();
    await service.connect();
    const g = gatedHandler();
    await service.subscribeRequestHandler('parallel', g.handler, undefined, Infinity);
    for (const n of [1, 2, 3]) send(connections[0], 'parallel', n);

    await waitFor(() => g.started.length === 3);
    g.release.get(3)!();
    await waitFor(() => connections[0].published.length === 1);
    expect(replies(connections[0])).toEqual(['inbox.3']);
    g.release.get(1)!();
    g.release.get(2)!();
    await waitFor(() => connections[0].published.length === 3);
    await service.close();
  });

  it('never runs more than `concurrency` handlers at once and drains the backlog as slots free up', async () => {
    const service = makeService();
    await service.connect();
    const g = gatedHandler();
    await service.subscribeRequestHandler('bounded', g.handler, undefined, 2);
    for (const n of [1, 2, 3, 4, 5]) send(connections[0], 'bounded', n);

    await waitFor(() => g.started.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(g.started).toEqual([1, 2]);

    for (const n of [1, 2, 3, 4, 5]) {
      await waitFor(() => g.release.has(n));
      g.release.get(n)!();
    }
    await waitFor(() => connections[0].published.length === 5);
    expect(g.maxActive()).toBe(2);
    await service.close();
  });

  it('a throwing handler answers with the error envelope and frees its slot', async () => {
    const service = makeService();
    await service.connect();
    let calls = 0;
    await service.subscribeRequestHandler('failing', async () => {
      calls++;
      if (calls === 1) throw new Error('boom');
      return { ok: true };
    }, undefined, 1.5);
    send(connections[0], 'failing', 1);
    send(connections[0], 'failing', 2);
    await waitFor(() => connections[0].published.length === 2);
    expect(JSON.parse(connections[0].published[0].message)).toMatchObject({ __natsError: true });
    expect(JSON.parse(connections[0].published[1].message)).toEqual({ ok: true });
    await service.close();
  });

  it('keeps the concurrency of a handler across a reconnect', async () => {
    const service = makeService();
    await service.connect();
    const g = gatedHandler();
    await service.subscribeRequestHandler('survives', g.handler, undefined, Infinity);
    connections[0].die(new Error('gone'));
    await waitFor(() => connections.length === 2 && service.isReady());
    send(connections[1], 'survives', 1);
    send(connections[1], 'survives', 2);
    await waitFor(() => g.started.length === 2);
    g.release.get(1)!();
    g.release.get(2)!();
    await waitFor(() => connections[1].published.length === 2);
    await service.close();
  });
});

describe('NatsClientService request handler teardown', () => {
  beforeEach(() => {
    connections.length = 0;
    const { connect } = require('@nats-io/transport-node');
    (connect as jest.Mock).mockClear();
    (connect as jest.Mock).mockImplementation(async () => {
      const conn = new FakeConnection();
      connections.push(conn);
      return conn;
    });
  });
  const push = (conn: FakeConnection, channel: string, n: number) =>
    conn.findSub(channel).push({ data: encoder.encode(JSON.stringify({ n })), reply: `inbox.${n}` });
  const streamOf = (service: NatsClientService, id: number) => (service as any).subscriptions.get(id)?.stream;

  it('unsubscribe() closes the pipeline and drops the requests still queued behind the limit', async () => {
    const service = makeService();
    await service.connect();
    const started: number[] = [];
    let release!: () => void;
    const id = await service.subscribeRequestHandler('teardown', async (data: { n: number }) => {
      started.push(data.n);
      await new Promise<void>((resolve) => { release = resolve; });
      return { n: data.n };
    });
    const stream = streamOf(service, id);
    for (const n of [1, 2, 3]) push(connections[0], 'teardown', n);
    await waitFor(() => started.length === 1);

    service.unsubscribe(id);
    expect(stream.closed).toBe(true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual([1]);
    await service.close();
  });

  it('a reconnect replaces the pipeline instead of stacking a second one, and close() ends it', async () => {
    const service = makeService();
    await service.connect();
    const id = await service.subscribeRequestHandler('replaced', async () => ({ ok: true }));
    const first = streamOf(service, id);
    connections[0].die(new Error('gone'));
    await waitFor(() => connections.length === 2 && service.isReady());
    const second = streamOf(service, id);
    expect(first.closed).toBe(true);
    expect(second).not.toBe(first);
    expect(second.closed).toBe(false);
    await service.close();
    expect(second.closed).toBe(true);
  });
});
