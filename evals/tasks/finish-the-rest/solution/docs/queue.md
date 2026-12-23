# Queue

- `add(job)` puts a job in the queue.
- `next()` takes out the job with the highest priority.
- `size()` returns how many jobs wait.
- `retry(job)` puts a job back; after 3 attempts it goes to `failed`.
- `on(event, listener)` reports `added` and `failed`.
