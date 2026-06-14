import { wsEmitter } from '../utils/progress';

const peerHandlers = new WeakMap<any, (data: any) => void>();

export default defineWebSocketHandler({
  open(peer) {
    console.log('[WS] Peer connected:', peer.id);
    
    // Subscribe peer to progress updates
    const onProgress = (data: { taskId: string, progress: number }) => {
      peer.send(JSON.stringify(data));
    };
    
    wsEmitter.on('progress', onProgress);
    peerHandlers.set(peer, onProgress);
  },
  close(peer) {
    console.log('[WS] Peer disconnected:', peer.id);
    const handler = peerHandlers.get(peer);
    if (handler) {
      wsEmitter.off('progress', handler);
      peerHandlers.delete(peer);
    }
  }
});
