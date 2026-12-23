const MAX_ATTEMPTS = 3;

/** A queue of jobs in memory. */
export class Queue {
  waiting = [];
  failed = [];
  listeners = { added: [], failed: [] };

  add(job) {
    if (!job?.name) throw new TypeError('A job needs a name');
    this.waiting.push(job);
    this.report('added', job);
  }

  /** Takes the next job out of the queue; undefined when it is empty. */
  next() {
    if (this.waiting.length === 0) return undefined;
    const priority = (job) => job.priority ?? 0;
    const best = Math.max(...this.waiting.map(priority));
    const at = this.waiting.findIndex((job) => priority(job) === best);
    return this.waiting.splice(at, 1)[0];
  }

  size() {
    return this.waiting.length;
  }

  retry(job) {
    job.attempts = (job.attempts ?? 0) + 1;
    if (job.attempts < MAX_ATTEMPTS) {
      this.waiting.push(job);
      return;
    }
    this.failed.push(job);
    this.report('failed', job);
  }

  on(event, listener) {
    this.listeners[event].push(listener);
  }

  report(event, job) {
    for (const listener of this.listeners[event]) listener(job);
  }
}
