import { assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { App } from "fresh";
import { handler as login } from "../routes/api/login.ts";
import { handler as logout } from "../routes/api/logout.ts";
import type { State } from "../utils.ts";
import { authenticate } from "./auth.ts";
import { openKv } from "./kv.ts";

Deno.test("Proxied login sets an HttpOnly cookie and stale logout clears it", async () => {
	const app = new App<State>({ mode: "development" });
	app.post("/api/login", login.POST);
	app.post("/api/logout", logout.POST);
	const handle = app.handler();
	const originalFetch = globalThis.fetch;
	const originalPath = Deno.env.get("DENO_KV_PATH");
	Deno.env.set("DENO_KV_PATH", ":memory:");
	globalThis.fetch = () =>
		Promise.resolve(
			Response.json({
				access_token: "eight-sleep-token",
				expires_in: 3600,
				refresh_token: "eight-sleep-refresh-token",
				token_type: "Bearer",
				userId: "test-user",
			}),
		);
	try {
		using _db = await openKv();
		const response = await handle(
			new Request("http://freesleep.test/api/login", {
				method: "POST",
				headers: { "X-Forwarded-Proto": "https" },
				body: JSON.stringify({
					username: "test@example.com",
					password: "password",
				}),
			}),
		);
		assertEquals(response.status, 200);
		assertEquals(await response.json(), { success: true });
		const cookie = response.headers.get("Set-Cookie") ?? "";
		assertMatch(cookie, /^SESSION=[\da-f-]{36};/);
		for (const attribute of [
			"Secure",
			"HttpOnly",
			"SameSite=Strict",
			"Max-Age=2592000",
		]) {
			assertStringIncludes(cookie, attribute);
		}
		const sessionCookie = cookie.split(";")[0];
		const session = sessionCookie.slice("SESSION=".length);
		assertEquals(
			await authenticate(
				new Request("http://freesleep.test", {
					headers: { Authorization: `Bearer ${session}` },
				}),
			),
			session,
		);
		for (let attempt = 0; attempt < 2; attempt++) {
			const loggedOut = await handle(
				new Request("http://freesleep.test/api/logout", {
					method: "POST",
					headers: { Cookie: sessionCookie, "X-Forwarded-Proto": "https" },
				}),
			);
			assertEquals(loggedOut.status, 200);
			const deleted = loggedOut.headers.get("Set-Cookie") ?? "";
			assertMatch(deleted, /^SESSION=;/);
			assertStringIncludes(deleted, "Max-Age=0");
			assertStringIncludes(deleted, "Secure");
		}
	} finally {
		globalThis.fetch = originalFetch;
		if (originalPath === undefined) {
			Deno.env.delete("DENO_KV_PATH");
		} else {
			Deno.env.set("DENO_KV_PATH", originalPath);
		}
	}
});
