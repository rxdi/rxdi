import { Service } from '../../decorators/service/Service';
import { Observable } from 'rxjs';

@Service()
export class LazyFactory {
  lazyFactories: Map<any, any> = new Map();
  setLazyFactory(
    provide: string,
    factory: Observable<Function> | Promise<Function>
  ) {
    this.lazyFactories.set(provide, factory);
    return this.getLazyFactory(provide);
  }
  getLazyFactory(provide: any) {
    return this.lazyFactories.get(this.key(provide));
  }
  has(provide: any) {
    return this.lazyFactories.has(this.key(provide));
  }
  /** a class token is registered under its name (ModuleService.setServices) */
  private key(provide: any) {
    return provide && provide.constructor === Function && !this.lazyFactories.has(provide)
      ? provide.name
      : provide;
  }
}
