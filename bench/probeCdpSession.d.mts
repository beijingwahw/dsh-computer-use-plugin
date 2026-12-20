interface ProbeSocket {
  readonly readyState: number;
  addEventListener(type: string, callback: (event: { data?: unknown }) => void, options?: { once?: boolean }): void;
  send(frame: string): void;
  close(): void;
}

interface SessionOptions {
  title: string;
  connect?: (target: string) => ProbeSocket;
  now?: () => number;
}

interface PageReader {
  read(): Promise<string>;
  close(): void;
}

interface ProbePage {
  readonly browserSocket: string;
  open(options: SessionOptions & { mode: 'edge' }): PageReader & { reset(): Promise<true> };
  open(options: SessionOptions & { mode: 'diagnostic' }): PageReader & {
    ground(): Promise<true>;
    focus(): Promise<true>;
    insertText(text: string, beforeSend: () => void): Promise<void>;
  };
}

export function probeBrowserSocket(profile: string): string | null;
export function discoverProbePage(profile: string, pageUrl: string, remainingMs?: number,
  request?: typeof fetch): Promise<ProbePage | null>;
