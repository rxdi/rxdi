import { defer, from, isObservable, Observable, of, forkJoin } from 'rxjs';
import { shareReplay, switchMap } from 'rxjs/operators';
import { Container } from '../../container';
import { Service } from '../../decorators/service/Service';
import { LazyFactory } from '../lazy-factory/lazy-factory.service';
import { PluginService } from '../plugin/plugin.service';
import { ServiceArgumentsInternal } from '../../decorators/module/module.interfaces';
import { Injector } from '../../decorators/injector/injector.decorator';
import { ModuleValidators } from './helpers/validators';
import {
 constructorWatcherService,
 ConstructorWatcherService,
} from '../constructor-watcher/constructor-watcher';
import { ControllersService } from '../controllers/controllers.service';
import { EffectsService } from '../effect/effect.service';
import { ComponentsService } from '../components/components.service';
import { BootstrapsServices } from '../bootstraps/bootstraps.service';
import { ServicesService } from '../services/services.service';
import { CacheLayer, CacheLayerItem } from '../../services/cache/';
import { ReflectDecorator } from '../../helpers/reflect.decorator';

@Service()
export class ModuleService {
 public watcherService: ConstructorWatcherService = constructorWatcherService;

 @Injector(LazyFactory) private lazyFactoryService: LazyFactory;
 @Injector(PluginService) private pluginService: PluginService;
 @Injector(ComponentsService) private componentsService: ComponentsService;
 @Injector(ControllersService) private controllersService: ControllersService;
 @Injector(EffectsService) private effectsService: EffectsService;
 @Injector(BootstrapsServices) private bootstraps: BootstrapsServices;
 @Injector(ModuleValidators) private validators: ModuleValidators;
 @Injector(ServicesService) private servicesService: ServicesService;

 setServices(
  services: ServiceArgumentsInternal[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  services.forEach((service) => {
   this.validators.validateServices(service, original);

   // A lazy factory resolves its deps at Bootstrap (setUseFactory), when
   // every module has registered its providers - not here, at decoration
   // time, where a token of a module imported later does not exist yet.
   if (!(service.lazy && service.useFactory)) {
    this.setInjectedDependencies(service);
   }

   if (service.provide && service.provide.constructor === Function) {
    service.provide = service.provide['name'];
   }

   if (service.provide && service.useFactory) {
    this.setUseFactory(service);
   } else if (
    service.provide &&
    service.useClass &&
    service.useClass.constructor === Function
   ) {
    this.setUseClass(service);
   } else if (service.provide && service.useValue) {
    this.setUseValue(service);
   } else {
    currentModule.putItem({ data: <any>service, key: service.name });
    this.servicesService.register(service);
   }
  });
 }

 setInjectedDependencies(service) {
  service.deps = service.deps || [];
  if (service.deps.length) {
   service.deps = service.deps.map((dep) => {
    if (!Container.has(dep) && this.lazyFactoryService.has(dep)) {
     throw new Error(
      `'${dep?.name ?? dep}' is a lazy provider (lazy: true): a provider that depends on it must be lazy too, so it waits for it at Bootstrap.`,
     );
    }
    return Container.get(dep);
   });
  }
 }

 /** A dep's value at Bootstrap: another lazy factory is awaited first. */
 private resolveDep$(dep: unknown): Observable<unknown> {
  if (this.lazyFactoryService.has(dep)) {
   return from(this.lazyFactoryService.getLazyFactory(dep));
  }
  return defer(() => of(Container.get(dep as never)));
 }

 setUseValue(service) {
  Container.set(service.provide, service.useValue);
  if (service.lazy) {
   this.lazyFactoryService.setLazyFactory(
    service.provide,
    of(Container.get(service.provide)),
   );
  }
 }

 setUseClass(service) {
  if (service.lazy) {
   this.lazyFactoryService.setLazyFactory(
    service.provide,
    of(Container.get(service.useClass)),
   );
  } else {
   Container.set(service.provide, Container.get(service.useClass));
  }
 }

 setUseFactory(service) {
  const factory = service.useFactory;
  if (service.lazy) {
   // Runs once, when Bootstrap subscribes - after every module registered
   // its providers. Deps that are lazy factories themselves are awaited.
   const deps = [...(service.deps || [])];
   const value$ = defer(() =>
    deps.length ? forkJoin(deps.map((d) => this.resolveDep$(d))) : of([]),
   ).pipe(
    switchMap((resolved: unknown[]) => {
     const result = factory(...resolved);
     return isObservable(result) || result instanceof Promise
      ? from(result as Promise<unknown>)
      : of(result);
    }),
    shareReplay(1),
   );
   service.useFactory = () => value$;
   this.lazyFactoryService.setLazyFactory(service.provide, value$ as never);
  } else {
   service.useFactory = () => factory(...service.deps);
   Container.set(service.provide, service.useFactory());
  }
 }

 setControllers(
  controllers: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  controllers.forEach((controller) => {
   this.validators.validateController(controller, original);
   currentModule.putItem({
    data: controller,
    key: controller.name,
   });
   this.controllersService.register(controller);
  });
 }

 setEffects(
  effects: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  effects.forEach((effect) => {
   this.validators.validateEffect(effect, original);
   currentModule.putItem({
    data: effect,
    key: effect.name,
   });
   this.effectsService.register(effect);
  });
 }

 setComponents(
  components: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  components.forEach((component) => {
   if (!component['metadata']) {
    ReflectDecorator({}, { type: 'component' })(component);
   }
   this.validators.validateComponent(component, original);
   currentModule.putItem({
    data: component,
    key: component.name,
   });
   this.componentsService.register(component);
  });
 }

 setPlugins(
  plugins: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  plugins.forEach((plugin) => {
   this.validators.validatePlugin(plugin, original);
   currentModule.putItem({
    data: plugin,
    key: plugin.name,
   });
   this.pluginService.register(plugin);
  });
 }

 setBootstraps(
  bootstraps: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  bootstraps.forEach((bootstrap) => {
   if (!bootstrap['metadata']) {
    ReflectDecorator({}, { type: 'component' })(bootstrap);
   }
   this.validators.validateEmpty(bootstrap, original, bootstrap['metadata']['type']);
   currentModule.putItem({
    data: bootstrap,
    key: bootstrap.name,
   });
   this.bootstraps.register(bootstrap);
  });
 }

 setAfterPlugins(
  plugins: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  plugins.forEach((plugin) => {
   this.validators.validatePlugin(plugin, original);
   currentModule.putItem({
    data: plugin,
    key: plugin.name,
   });
   this.pluginService.registerAfter(plugin);
  });
 }

 setBeforePlugins(
  plugins: Function[],
  original: ServiceArgumentsInternal,
  currentModule: CacheLayer<CacheLayerItem<Function>>,
 ) {
  plugins.forEach((plugin) => {
   this.validators.validatePlugin(plugin, original);
   currentModule.putItem({
    data: plugin,
    key: plugin.name,
   });
   this.pluginService.registerBefore(plugin);
  });
 }

 setImports(imports: Function[], original: ServiceArgumentsInternal) {
  imports.forEach((m: any) => {
   this.validators.validateImports(m, original);
   if (!m) {
    throw new Error('Missing import module');
   } else {
    Container.get(m);
   }
  });
 }
}
