/** One browser: keeps its cookies and says which page it is on. */
export class Browser {
  readonly base: string;
  readonly origin: string;
  readonly cookies = new Map<string, string>();

  constructor(base: string, origin: string) {
    this.base = base;
    this.origin = origin;
  }

  fetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await fetch(this.base + path, { redirect: "manual", ...init, headers: { origin: this.origin, cookie, ...(init.headers as Record<string, string>) } });
    for (const set of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(set)!;
      if (/max-age=0/i.test(set)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    return response;
  };
  send = (method: string, path: string, body?: unknown) =>
    this.fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
