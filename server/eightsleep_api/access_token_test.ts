import { assertEquals, assertRejects } from "@std/assert";
import { credentialsKey } from "../credentials.ts";
import { openKv } from "../kv.ts";
import { createSession, removeSession } from "../session.ts";
import { accessTokenKey, withAccessToken } from "./access_token.ts";
import { EightSleepApiError, setTemperature } from "./http.ts";

Deno.test("Token refresh deduplicates invalid-cache and concurrent 401 recovery", async () => {
	const env = {
		DENO_KV_PATH: ":memory:",
		FREESLEEP_ENCRYPTION_KEY: btoa("a".repeat(32)),
		EIGHTSLEEP_CLIENT_ID: "override-id",
		EIGHTSLEEP_CLIENT_SECRET: "override-secret",
	};
	const previous = Object.entries(env).map(([name, value]) => {
		const original = Deno.env.get(name);
		Deno.env.set(name, value);
		return [name, original] as const;
	});
	const originalFetch = globalThis.fetch;
	const token = {
		access_token: "initial",
		expires_in: 3600,
		expires_at: Date.now() + 3_600_000,
		refresh_token: "refresh-token",
		token_type: "Bearer",
		userId: "test-user",
	};
	let logins = 0;
	const writes: string[] = [];
	const bothRejected = Promise.withResolvers<void>();
	let rejectAllWrites = false;
	globalThis.fetch = async (input, init) => {
		if (String(input) === "https://auth-api.8slp.net/v1/tokens") {
			assertEquals(JSON.parse(String(init?.body)), {
				client_id: "override-id",
				client_secret: "override-secret",
				grant_type: "password",
				username: "test@example.com",
				password: "test-password",
			});
			return Response.json({ ...token, access_token: `token-${++logins}` });
		}
		const authorization = new Headers(init?.headers).get("Authorization") ?? "";
		writes.push(authorization);
		if (authorization === "Bearer token-1") {
			if (writes.length === 2) {
				bothRejected.resolve();
			}
			await bothRejected.promise;
			return new Response(null, { status: 401 });
		}
		return new Response(null, { status: rejectAllWrites ? 401 : 204 });
	};
	try {
		using db = await openKv();
		const session = await createSession(
			{ username: "test@example.com", password: "test-password" },
			token,
		);
		await db.set(accessTokenKey(session), { expires_at: token.expires_at });
		const readToken = () =>
			withAccessToken(session, (value) => Promise.resolve(value.access_token));
		assertEquals(await Promise.all([readToken(), readToken()]), [
			"token-1",
			"token-1",
		]);
		assertEquals(logins, 1);

		const write = () =>
			withAccessToken(session, (value) =>
				setTemperature(value.userId, 20, value),
			);
		await Promise.all([write(), write()]);
		assertEquals(writes, [
			"Bearer token-1",
			"Bearer token-1",
			"Bearer token-2",
			"Bearer token-2",
		]);
		assertEquals(logins, 2);
		assertEquals(await readToken(), "token-2");

		rejectAllWrites = true;
		const error = await assertRejects(write, EightSleepApiError);
		assertEquals(error.status, 401);
		assertEquals(writes.slice(-2), ["Bearer token-2", "Bearer token-3"]);
		assertEquals(logins, 3);

		await removeSession(session);
		assertEquals((await db.get(credentialsKey(session))).value, null);
		assertEquals((await db.get(accessTokenKey(session))).value, null);
		assertEquals((await db.get(["sessions", "test@example.com"])).value, null);
	} finally {
		globalThis.fetch = originalFetch;
		for (const [name, original] of previous) {
			if (original === undefined) {
				Deno.env.delete(name);
			} else {
				Deno.env.set(name, original);
			}
		}
	}
});
