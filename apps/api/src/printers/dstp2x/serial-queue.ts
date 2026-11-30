/**
 * Ejecuta tareas de una en una. El SDK exige uso exclusivo del USB, así que
 * todas las operaciones contra el servicio del fabricante pasan por aquí.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
