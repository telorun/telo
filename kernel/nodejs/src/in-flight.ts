/**
 * The dispatches each instance is serving, so a replaced one is unwound only
 * once the last of them has ended: a dispatch lasts until it returned and every
 * stream in what it returned was read to its end, abandoned or dropped.
 */
import type { Stream } from "@telorun/sdk";
import { DISPATCH_ENDED, replaceStreams, StreamOwner, type WalkGuide } from "./held-streams.js";
import { workingFor } from "./outgoing-generation.js";

interface Serving {
  count: number;
  idle: (() => void)[];
}

const serving = new WeakMap<object, Serving>();

/** One more thing `instance` is still at; the returned function ends it once. */
function begin(instance: object): () => void {
  let entry = serving.get(instance);
  if (!entry) serving.set(instance, (entry = { count: 0, idle: [] }));
  const own = entry;
  own.count += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    own.count -= 1;
    if (own.count === 0) for (const resolve of own.idle.splice(0)) resolve();
  };
}

/** A stream nobody holds any more ends with it, read to its end or not. */
const dropped = new FinalizationRegistry<() => void>((end) => end());

/** Instances a reconcile may replace: only their dispatches are counted, so a
 *  run nothing replaces pays one lookup for each. */
const replaceable = new WeakSet<object>();

export function mayBeReplaced(instance: object): void {
  replaceable.add(instance);
}

export function isReplaceable(instance: object): boolean {
  return replaceable.has(instance);
}

/** Whose dispatches each stream is watched for: one is watched once for each. */
const watchedFor = new WeakMap<object, WeakSet<object>>();

/** Keep the dispatch of `instance` that returned `stream` in flight until every
 *  reading of it has ended, or nobody holds it. The stream stays the object it is. */
function whileRead(stream: Stream<unknown>, instance: object, guide: WalkGuide | undefined): void {
  let watched = watchedFor.get(stream);
  if (!watched) watchedFor.set(stream, (watched = new WeakSet()));
  if (watched.has(instance)) return;
  watched.add(instance);
  const read = stream[Symbol.asyncIterator];
  const unread = begin(instance);
  const token = {};
  const iterate = function (this: Stream<unknown>): AsyncIterator<unknown> {
    const end = begin(instance);
    dropped.unregister(token);
    unread();
    let reader: AsyncIterator<unknown>;
    try {
      reader = read.call(this);
    } catch (error) {
      end();
      throw error;
    }
    const reading: AsyncIterator<unknown> = {
      async next(...args: [] | [unknown]) {
        try {
          const step = await workingFor(instance, () => reader.next(...args));
          if (step.done) end();
          else heldWhileRead(step.value, instance, guide);
          return step;
        } catch (error) {
          end();
          throw error;
        }
      },
      async return(value?: unknown) {
        try {
          return (await reader.return?.(value)) ?? { done: true, value };
        } finally {
          end();
        }
      },
      async throw(error?: unknown) {
        try {
          if (reader.throw) return await reader.throw(error);
          throw error;
        } finally {
          end();
        }
      },
    };
    dropped.register(reading, end);
    return reading;
  };
  Object.defineProperty(stream, Symbol.asyncIterator, { value: iterate, configurable: true, writable: true });
  dropped.register(stream, unread, token);
}

/** `value`, which a dispatch of `instance` returned, keeps that dispatch in
 *  flight until each stream in it is read. A subtree the contract proves holds
 *  no stream is not entered. */
function heldWhileRead(value: unknown, instance: object, guide: WalkGuide | undefined): void {
  if (typeof value !== "object" || value === null || value instanceof Uint8Array) return;
  replaceStreams(value, guide, (stream, held, itemGuide) => {
    if (held) {
      // One the runtime already holds reports its own end.
      const reader = new StreamOwner(undefined, DISPATCH_ENDED);
      held.comesFrom(instance);
      held.addProducer(reader);
      reader.produce();
      reader.onClose(begin(instance));
    } else whileRead(stream, instance, itemGuide);
    return stream;
  });
}

/** `call`, a dispatch entering `instance`, counted until it has ended where a
 *  reconcile may replace the instance. */
export function dispatching<T>(instance: object, guide: () => WalkGuide | undefined, call: () => T): T {
  if (!replaceable.has(instance)) return call();
  const end = begin(instance);
  const returned = (value: unknown): unknown => {
    try {
      heldWhileRead(value, instance, guide());
      return value;
    } finally {
      end();
    }
  };
  let result: T;
  try {
    result = call();
  } catch (error) {
    end();
    throw error;
  }
  if (result instanceof Promise) {
    return result.then(returned, (error: unknown) => {
      end();
      throw error;
    }) as T;
  }
  return returned(result) as T;
}

/** Resolves once `instance` serves no dispatch. */
export async function idle(instance: object): Promise<void> {
  const entry = serving.get(instance);
  if (entry && entry.count > 0) await new Promise<void>((resolve) => entry.idle.push(resolve));
}
