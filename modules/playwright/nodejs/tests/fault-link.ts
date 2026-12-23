/** Makes the call it is given, or answers in its place. */
export type Hook = (call: () => Promise<unknown>) => Promise<unknown>;

/** What a caller reaches a contract through: the next call of a method can be
 *  interrupted, or every one cut. */
export class FaultLink<Method extends PropertyKey> {
  private readonly hooks: Array<{ method: Method; hook: Hook }> = [];
  private down = false;

  /** The next call of `method` is `hook`'s to make, or not. */
  next(method: Method, hook: Hook): void {
    this.hooks.push({ method, hook });
  }

  cut(): void {
    this.down = true;
  }

  restore(): void {
    this.down = false;
  }

  protected async pass<T>(method: Method, call: () => Promise<T>): Promise<T> {
    const at = this.hooks.findIndex((held) => held.method === method);
    if (at !== -1) return (await this.hooks.splice(at, 1)[0]!.hook(call)) as T;
    if (this.down) throw new Error("connection refused");
    return call();
  }
}

/** The call takes effect and is answered with `err`. */
export const landsThenRaises =
  (err: Error): Hook =>
  async (call) => {
    await call();
    throw err;
  };
/** The call takes no effect and is answered with `err`. */
export const raises =
  (err: Error): Hook =>
  async () => {
    throw err;
  };

export const landsThenThrows = landsThenRaises(new Error("connection reset"));
export const throwsBeforeLanding = raises(new Error("connection refused"));
