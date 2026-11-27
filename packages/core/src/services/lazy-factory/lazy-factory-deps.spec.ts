import 'jest';
import { lastValueFrom } from 'rxjs';

import { Container } from '../../container/Container';
import { InjectionToken } from '../../container/Token';
import { Service as Injectable } from '../../decorators/service/Service';
import { Module } from '../../decorators/module/module.decorator';
import { ModuleWithServices } from '../../decorators/module/module.interfaces';
import { Bootstrap } from '../../helpers/bootstrap';

/**
 * A lazy factory used to run (and look up its deps) when its module was
 * decorated: a dep registered by a module imported LATER - or another lazy
 * factory - was "not found" (legends: HealthModule before
 * RoutingRedisModule, 2026-11-27). Now lazy factories run at Bootstrap.
 */
const CLIENT = new InjectionToken<{ name: string }>('spec-lazy-client');
const CHECKED = new InjectionToken<string>('spec-lazy-checked');
const COUNT = new InjectionToken<number>('spec-lazy-count');

@Injectable()
class Helper {
  greet = (n: string) => `hello ${n}`;
}

let factoryRuns = 0;

@Module()
class ConsumerModule {
  // declared (and imported) BEFORE the module that provides CLIENT
  static forRoot(): ModuleWithServices {
    return {
      module: ConsumerModule,
      providers: [
        {
          provide: CHECKED,
          lazy: true,
          deps: [CLIENT, Helper],
          useFactory: async (client: { name: string }, helper: Helper) => {
            factoryRuns++;
            return helper.greet(client.name);
          },
        },
        {
          // a non-async lazy factory depending on another lazy one
          provide: COUNT,
          lazy: true,
          deps: [CHECKED],
          useFactory: (checked: string) => checked.length,
        },
      ],
    };
  }
}

@Module()
class ClientModule {
  static forRoot(): ModuleWithServices {
    return {
      module: ClientModule,
      providers: [
        {
          provide: CLIENT,
          lazy: true,
          useFactory: () =>
            new Promise((r) => setTimeout(() => r({ name: 'redis' }), 20)),
        },
      ],
    };
  }
}

@Module({
  imports: [ConsumerModule.forRoot(), ClientModule.forRoot()],
  providers: [Helper],
})
class AppModule {}

describe('lazy factories resolve their deps at Bootstrap', () => {
  it('waits for a lazy dep of a module imported later, runs once', async () => {
    await lastValueFrom(Bootstrap(AppModule));
    expect(Container.get(CHECKED)).toBe('hello redis');
    expect(Container.get(COUNT)).toBe('hello redis'.length);
    expect(factoryRuns).toBe(1);
  });
});
