import { assert, assertEquals, assertRejects } from "@std/assert";
import { EightSleepApiError, request, setTemperature } from "./http.ts";
import type { AccessToken } from "./model/index.ts";

const url = "https://app-api.8slp.net/v1/test";
const token: AccessToken = {
	access_token: "test-token",
	expires_at: Date.now() + 3_600_000,
	expires_in: 3600,
	refresh_token: "test-refresh-token",
	token_type: "Bearer",
	userId: "test-user",
};

Deno.test("Requests merge headers and default to JSON only with a body", async () => {
	const originalFetch = globalThis.fetch;
	const sentHeaders: Headers[] = [];
	globalThis.fetch = (_, init) => {
		sentHeaders.push(new Headers(init?.headers));
		return Promise.resolve(new Response(null, { status: 204 }));
	};
	try {
		await request(url, token, {
			headers: new Headers({ Accept: "application/json" }),
		});
		await request(url, undefined, { method: "POST", body: "{}" });
		await request(url, undefined, {
			method: "POST",
			headers: [
				["Content-Type", "text/plain"],
				["X-Test", "header"],
			],
			body: "test",
		});
		assertEquals(sentHeaders[0].get("Accept"), "application/json");
		assertEquals(sentHeaders[0].get("Authorization"), "Bearer test-token");
		assertEquals(sentHeaders[0].get("Content-Type"), null);
		assertEquals(sentHeaders[1].get("Content-Type"), "application/json");
		assertEquals(sentHeaders[2].get("Content-Type"), "text/plain");
		assertEquals(sentHeaders[2].get("X-Test"), "header");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

Deno.test("Requests time out and honor caller cancellation", async () => {
	const originalFetch = globalThis.fetch;
	const originalTimeout = AbortSignal.timeout;
	AbortSignal.timeout = (ms) => {
		assertEquals(ms, 15_000);
		return originalTimeout(10);
	};
	globalThis.fetch = (_, init) => {
		const signal = init?.signal;
		assert(signal);
		return new Promise((_, reject) => {
			signal.throwIfAborted();
			signal.addEventListener("abort", () => reject(signal.reason), {
				once: true,
			});
		});
	};
	try {
		const caller = new AbortController();
		const timedOut = await assertRejects(
			() => request(url, token, { signal: caller.signal }),
			DOMException,
		);
		assertEquals(timedOut.name, "TimeoutError");
		const requestInFlight = request(url, token, { signal: caller.signal });
		caller.abort();
		const aborted = await assertRejects(() => requestInFlight, DOMException);
		assertEquals(aborted.name, "AbortError");
	} finally {
		globalThis.fetch = originalFetch;
		AbortSignal.timeout = originalTimeout;
	}
});

Deno.test("Requests cancel error bodies and unused temperature-write bodies", async () => {
	const originalFetch = globalThis.fetch;
	const cancelled: number[] = [];
	let status = 401;
	globalThis.fetch = () => {
		const responseStatus = status;
		const stream = new ReadableStream({
			cancel() {
				cancelled.push(responseStatus);
			},
		});
		return Promise.resolve(new Response(stream, { status: responseStatus }));
	};
	try {
		const error = await assertRejects(
			() => request(url, token),
			EightSleepApiError,
		);
		assertEquals(error.status, 401);
		status = 200;
		await setTemperature(token.userId, 20, token);
		assertEquals(cancelled, [401, 200]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
