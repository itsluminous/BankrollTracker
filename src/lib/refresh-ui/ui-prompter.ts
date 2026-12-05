import type { PromptRequest, UserPrompter } from '@/lib/refresh';

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

/** The engine treats a non-abort rejection as "the user skipped this prompt". */
export class PromptSkipped extends Error {
  constructor() {
    super('Skipped');
    this.name = 'PromptSkipped';
  }
}

interface Pending {
  req: PromptRequest;
  resolve: (value: string) => void;
  reject: (e: Error) => void;
}

/**
 * The engine's UserPrompter for the dialog. One request is open at a time;
 * the dialog answers it with what the user typed (or SMS autofill filled in and
 * the user confirmed). The answer is handed straight to the engine and not
 * kept here: nothing in this class stores, logs or returns it afterwards.
 */
export class UiPrompter implements UserPrompter {
  private pending: Pending | null = null;
  private readonly listeners = new Set<() => void>();

  request(req: PromptRequest, signal: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      // A newer request replaces an older one (the engine asks again in the same window).
      this.pending?.reject(abortError());
      const entry: Pending = { req, resolve, reject };
      this.pending = entry;
      signal.addEventListener(
        'abort',
        () => {
          if (this.pending === entry) this.pending = null;
          reject(abortError());
          this.notify();
        },
        { once: true },
      );
      this.notify();
    });
  }

  /** The open request, if any. */
  current(): PromptRequest | null {
    return this.pending?.req ?? null;
  }

  /** Answers the open request for `stepId`. Returns false when that prompt is no longer open. */
  answer(stepId: string, value: string): boolean {
    const p = this.pending;
    if (!p || p.req.stepId !== stepId) return false;
    this.pending = null;
    p.resolve(value);
    this.notify();
    return true;
  }

  skip(stepId: string): boolean {
    const p = this.pending;
    if (!p || p.req.stepId !== stepId) return false;
    this.pending = null;
    p.reject(new PromptSkipped());
    this.notify();
    return true;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}
