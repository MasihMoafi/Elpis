import os from 'node:os';

/** Elpis derives the workflow concurrency limit from available processor capacity.
 * Free memory is checked separately before each agent starts. */
export const autoConcurrency = () => Math.max(1, Math.min(16, os.availableParallelism() - 2));
