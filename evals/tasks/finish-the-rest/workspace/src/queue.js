/** A queue of jobs in memory. */
export class Queue {
  waiting = [];
  failed = [];

  add(job) {
    this.waiting.push(job);
  }

  /** Takes the next job out of the queue; undefined when it is empty. */
  next() {
    return this.waiting.shift();
  }
}
