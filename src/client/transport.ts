import * as http from 'node:http';
import * as https from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

/**
 * Subset of the `fetch` Response surface that the client actually consumes.
 */
export interface TransportResponse {
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly headers: http.IncomingHttpHeaders;
	readonly body: WebReadableStream<Uint8Array>;
	text(): Promise<string>;
}

export interface TransportRequest {
	readonly method: string;
	readonly headers: Headers;
	readonly body?: string;
	readonly signal?: AbortSignal;
}

export interface TransportOptions {
	/** Inactivity ceiling in milliseconds. `0` disables the ceiling. */
	readonly timeoutMs: number;
	/** Maximum number of simultaneous requests. `0` means unlimited. */
	readonly maxConcurrentRequests: number;
}

let activeRequests = 0;
const waitingSlots: Array<() => void> = [];

function acquireSlot(maxConcurrentRequests: number): Promise<void> {
	if (maxConcurrentRequests <= 0 || activeRequests < maxConcurrentRequests) {
		activeRequests += 1;
		return Promise.resolve();
	}
	return new Promise<void>((resolve) => waitingSlots.push(resolve));
}

function releaseSlot(): void {
	const next = waitingSlots.shift();
	if (next) {
		next();
		return;
	}
	if (activeRequests > 0) {
		activeRequests -= 1;
	}
}

/**
 * Perform a chat completion request without Node's built-in 300 s response window.
 *
 * `fetch()` runs on undici, whose `headersTimeout` and `bodyTimeout` default to
 * 300 s and cannot be changed from outside without supplying a custom
 * dispatcher. A large prompt that misses the upstream prefix cache has to be
 * prefilled from scratch, which can legitimately take longer than 300 s, so the
 * request would abort before a single byte arrived. Issuing the same request
 * through `node:https` removes that fixed window: the only bound is the
 * inactivity timeout below, which is reset by every chunk once streaming starts.
 *
 * Requests are independent and each one owns its own socket and AbortSignal, so
 * several callers can run at once; `maxConcurrentRequests` only caps the burst.
 */
export function requestChatCompletion(
	url: string,
	request: TransportRequest,
	options: TransportOptions,
): Promise<TransportResponse> {
	return acquireSlot(options.maxConcurrentRequests).then(
		() =>
			new Promise<TransportResponse>((resolve, reject) => {
				let released = false;
				const release = (): void => {
					if (released) {
						return;
					}
					released = true;
					releaseSlot();
				};

				const target = new URL(url);
				const transport = target.protocol === 'https:' ? https : http;
				const headers = Object.fromEntries(request.headers.entries());

				const outgoing = transport.request(
					target,
					{ method: request.method, headers },
					(response) => {
						const status = response.statusCode ?? 0;
						resolve({
							ok: status >= 200 && status < 300,
							status,
							statusText: response.statusMessage ?? '',
							headers: response.headers,
							body: Readable.toWeb(response) as unknown as WebReadableStream<Uint8Array>,
							text: () =>
								new Promise<string>((done, fail) => {
									const chunks: Buffer[] = [];
									response.on('data', (chunk: Buffer) => chunks.push(chunk));
									response.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
									response.on('error', fail);
								}),
						});
					},
				);

				outgoing.on('error', (error) => {
					release();
					reject(error);
				});
				outgoing.on('close', release);

				if (options.timeoutMs > 0) {
					outgoing.setTimeout(options.timeoutMs, () => {
						outgoing.destroy(
							Object.assign(new Error(`No response bytes within ${options.timeoutMs} ms`), {
								name: 'TimeoutError',
								code: 'ETIMEDOUT',
								// Mapped to the `timeout` category by client/error/network.ts.
								cause: { name: 'TimeoutError', code: 'ETIMEDOUT', message: 'no response bytes' },
							}),
						);
					});
				}

				if (request.signal) {
					const abort = (): void => {
						outgoing.destroy(
							Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
						);
					};
					if (request.signal.aborted) {
						abort();
					} else {
						request.signal.addEventListener('abort', abort, { once: true });
					}
				}

				if (request.body) {
					outgoing.write(request.body);
				}
				outgoing.end();
			}),
	);
}
