import { EventEmitter } from 'events';

export const wsEmitter = new EventEmitter();

export function setProgress(id: string, progress: number, status?: string) {
  const p = Math.round(progress);
  wsEmitter.emit('progress', { taskId: id, progress: p, status });
}

// Keeping compatibility for now if needed
export function getProgress(id: string): number {
  return 0; 
}
