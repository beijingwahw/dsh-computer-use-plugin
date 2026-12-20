export interface FetchCall { url: string; init: RequestInit | undefined }

/** 每次创建独立记录，先保存请求再触发处理器，失败的尝试也计入序号。 */
export function recorder(handler: (call: FetchCall, n: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call, calls.length);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** 按调用顺序创建响应，超出队列后重复调用最后一个工厂。 */
export function queue(...resps: Array<() => Response>): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  return recorder((_call, n) => resps[Math.min(n - 1, resps.length - 1)]!());
}

export function bodyOf(call: FetchCall): any {
  return JSON.parse(String(call.init?.body));
}
