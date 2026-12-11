import { Container, Controller, ControllersService, Service } from '@rxdi/core';
import { NatsCall, NatsListener } from '../decorators';
import { NatsListenerHost } from './nats-listener.host';

/**
 * A @Controller whose module was not bootstrapped (left out by a ternary in
 * `imports`) must not answer on NATS - the decorators register the handler
 * when the class file is loaded, so before the gate every loaded controller
 * subscribed (hslcrash: the settlement pod placed bets).
 */
@Controller()
class WalletController {
  @NatsCall({ channel: 'gate.wallet.bet' })
  bet() {
    return 'wallet';
  }
}

@Controller()
class SettlementController {
  @NatsCall({ channel: 'gate.settlement.settle' })
  settle() {
    return 'settlement';
  }

  @NatsListener({ channel: 'gate.settlement.events' })
  onEvent() {
    return undefined;
  }
}

@Service()
class LooseService {
  @NatsListener({ channel: 'gate.service.events' })
  onEvent() {
    return undefined;
  }
}

describe('NatsListenerHost - only bootstrapped controllers subscribe', () => {
  const logger = { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const client = {
    subscribeRequestHandler: jest.fn(),
    subscribe: jest.fn(),
  };

  beforeAll(() => {
    // what constructing the bootstrapped module (WalletModule only) does
    Container.get(ControllersService).register(WalletController);
    const host = new NatsListenerHost(logger as never);
    (host as any).setupCallHandlers(client);
    (host as any).setupListenerHandlers(client);
  });

  const channels = (fn: jest.Mock) => fn.mock.calls.map((c) => c[0]);

  it('subscribes the bootstrapped controller', () => {
    expect(channels(client.subscribeRequestHandler)).toContain('gate.wallet.bet');
  });

  it('skips every handler of a controller outside the module tree', () => {
    expect(channels(client.subscribeRequestHandler)).not.toContain('gate.settlement.settle');
    expect(channels(client.subscribe)).not.toContain('gate.settlement.events');
  });

  it('still subscribes a @Service handler (created on injection, not listed)', () => {
    expect(channels(client.subscribe)).toContain('gate.service.events');
    expect(LooseService).toBeDefined();
  });

  it('no controllers registered at all = no gate', () => {
    jest
      .spyOn(Container.get(ControllersService), 'getControllers')
      .mockReturnValueOnce([]);
    expect(NatsListenerHost.isOutsideBootstrap(SettlementController)).toBe(false);
    expect(SettlementController).toBeDefined();
  });
});
