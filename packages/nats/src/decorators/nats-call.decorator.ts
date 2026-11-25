import { Container } from '@rxdi/core';
import { NatsClientService } from '../services/nats-client.service';
import { NatsListenerHost } from '../services/nats-listener.host';
import { NATS_LOGGER, NatsLogger } from '../interfaces';
import { NatsLoggerService } from '../services/nats-logger.service';
import { ConsoleNatsLogger } from '../interfaces/nats-logger';

export interface NatsCallOptions {
  channel: string;
  timeout?: number;
  queueGroup?: string;
  /**
   * How many requests this handler may serve at once (default 1: strictly
   * one at a time, in arrival order). Raise it - `Infinity` for no limit -
   * for a handler that awaits I/O, or one slow upstream call queues every
   * other caller of the channel behind it. Keep 1 for a handler whose
   * correctness depends on not interleaving with itself across an `await`.
   */
  concurrency?: number;
}

function getLogger(): NatsLoggerService {
  try {
    return Container.get(NATS_LOGGER) as NatsLoggerService;
  } catch {
    const logger = new ConsoleNatsLogger(false);
    return new NatsLoggerService(false, logger);
  }
}

export function NatsCall(options: NatsCallOptions): MethodDecorator {
  return function (
    target: Object,
    propertyKey: string | symbol,
    descriptor: TypedPropertyDescriptor<any>
  ) {
    const methodName = String(propertyKey);
    const classCtor = target.constructor;

    NatsListenerHost.registerCall(classCtor, methodName, options.channel, options.timeout || 30000, options.queueGroup, options.concurrency);
    const logger = getLogger();
    logger.debug(`[@NatsCall] Registered: ${classCtor.name}.${methodName} on ${options.channel}${options.queueGroup ? ` (queue: ${options.queueGroup})` : ''}`);

    return descriptor;
  };
}

export function NatsCallHandler(channel: string, timeout?: number, queueGroup?: string, concurrency?: number) {
  return NatsCall({ channel, timeout, queueGroup, concurrency });
}