/**
 * Ejecuta tareas de una en una. El SDK exige uso exclusivo del USB, así que todas las
 * operaciones contra el servicio del fabricante pasan por aquí. Si el navegador admite Web Locks,
 * además se toma un cerrojo con nombre para que dos pestañas de la estación no se mezclen.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly lockName?: string) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    const guarded = () => this.withLock(task);
    const result = this.tail.then(guarded, guarded);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private withLock<T>(task: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!this.lockName || !locks) return task();
    return locks.request(this.lockName, () => task()) as Promise<T>;
  }
}
