/** What is prepared once under each key. A failed preparation is not kept, so the next caller tries again. */
export class PreparedOnce<T> {
  private readonly held = new Map<string, Promise<T>>();

  get(key: string, prepare: () => Promise<T>): Promise<T> {
    const known = this.held.get(key);
    if (known !== undefined) return known;
    const preparing = prepare().catch((error: unknown) => {
      this.held.delete(key);
      throw error;
    });
    this.held.set(key, preparing);
    return preparing;
  }
}
