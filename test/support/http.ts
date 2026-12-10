/** A browser for server tests: the app's own requests, with its cookie, its host and its origin. */

/** What a test needs of the app: Hono's request(). */
export interface RequestTarget {
  request(input: string, init?: RequestInit): Response | Promise<Response>;
}

export const ORIGIN = 'http://localhost';

export interface Answer {
  status: number;
  /** The body read as JSON, or undefined when it is not JSON. */
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  text: string;
  headers: Headers;
}

/**
 * Sends requests as the web app does: host localhost, the app's Origin on
 * anything but GET, JSON bodies, and the session cookie the answers set.
 * `app` may be given late (a function), as tests build it in beforeAll.
 */
export class TestClient {
  cookie = '';

  constructor(private readonly target: RequestTarget | (() => RequestTarget)) {}

  get app(): RequestTarget {
    return typeof this.target === 'function' ? this.target() : this.target;
  }

  async req(method: string, path: string, body?: unknown, init: { headers?: Record<string, string> } = {}): Promise<Answer> {
    const res = await this.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        host: 'localhost',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    let json: Answer['json'];
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, text, headers: res.headers };
  }
}
