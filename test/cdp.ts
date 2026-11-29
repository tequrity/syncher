// A minimal Chrome DevTools client to drive a real Obsidian in the end-to-end tests.

export const PORT = 9333;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Cdp {
	private id = 0;
	private waiters = new Map<number, (v: any) => void>();
	constructor(private ws: WebSocket) {
		ws.onmessage = (ev) => {
			const m = JSON.parse(String(ev.data));
			if (m.id && this.waiters.has(m.id)) {
				this.waiters.get(m.id)!(m);
				this.waiters.delete(m.id);
			}
		};
	}
	static async attach(): Promise<Cdp> {
		for (let i = 0; i < 60; i++) {
			try {
				const list = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as any[];
				const page = list.find((p) => p.type === 'page' && !String(p.url).startsWith('devtools'));
				if (page) {
					const ws = new WebSocket(page.webSocketDebuggerUrl);
					await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
					return new Cdp(ws);
				}
			} catch {
				/* not up yet */
			}
			await sleep(500);
		}
		throw new Error('Obsidian DevTools endpoint did not come up');
	}
	/** Any DevTools protocol call. */
	async send<T = unknown>(method: string, params: object): Promise<T> {
		const id = ++this.id;
		const p = new Promise<any>((r) => this.waiters.set(id, r));
		this.ws.send(JSON.stringify({ id, method, params }));
		return (await p).result as T;
	}
	async eval<T = unknown>(expr: string, timeoutMs = 60000): Promise<T> {
		const id = ++this.id;
		const p = new Promise<any>((r) => this.waiters.set(id, r));
		this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true } }));
		// a page whose renderer is gone never answers: fail instead of waiting forever
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, j) => (timer = setTimeout(() => j(new Error(`Obsidian did not answer within ${timeoutMs} ms: ${expr.slice(0, 80)}`)), timeoutMs)));
		const m = await Promise.race([p, late]).finally(() => clearTimeout(timer));
		if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails));
		return m.result?.result?.value as T;
	}
	async until<T>(expr: string, what: string, timeoutMs = 20000): Promise<T> {
		const end = Date.now() + timeoutMs;
		for (;;) {
			// a page that reloads (e.g. mobile emulation) never answers: count that as "not yet"
			const v = await this.eval<T>(expr, 10000).catch(() => undefined as T);
			if (v) return v;
			if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
			await sleep(300);
		}
	}
	close(): void {
		this.ws.close();
	}
}
