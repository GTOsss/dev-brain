import {
  AbstractMessageReader,
  AbstractMessageWriter,
  type DataCallback,
  type Disposable,
  type Message,
  type MessageReader,
  type MessageWriter,
} from 'vscode-jsonrpc/browser';

/** JSON-RPC поверх WebSocket: один JSON-объект на один текстовый кадр. */
export class WebSocketMessageReader extends AbstractMessageReader implements MessageReader {
  constructor(private readonly socket: WebSocket) {
    super();
  }

  listen(callback: DataCallback): Disposable {
    const onMessage = (event: MessageEvent) => {
      try {
        const text = typeof event.data === 'string' ? event.data : String(event.data);
        callback(JSON.parse(text));
      } catch (error) {
        this.fireError(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const onClose = () => this.fireClose();
    const onError = () => this.fireError(new Error('WebSocket ошибка'));
    this.socket.addEventListener('message', onMessage);
    this.socket.addEventListener('close', onClose);
    this.socket.addEventListener('error', onError);
    return {
      dispose: () => {
        this.socket.removeEventListener('message', onMessage);
        this.socket.removeEventListener('close', onClose);
        this.socket.removeEventListener('error', onError);
      },
    };
  }
}

export class WebSocketMessageWriter extends AbstractMessageWriter implements MessageWriter {
  constructor(private readonly socket: WebSocket) {
    super();
  }

  write(msg: Message): Promise<void> {
    try {
      if (this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify(msg));
      }
    } catch (error) {
      this.fireError(error instanceof Error ? error : new Error(String(error)), msg);
    }
    return Promise.resolve();
  }

  end(): void {
    // сокет закрывается владельцем клиента
  }
}
