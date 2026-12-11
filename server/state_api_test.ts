import { assertEquals } from "@std/assert";
import { App } from "fresh";
import { handler } from "../routes/api/state.ts";
import type { State } from "../utils.ts";
import {
	type AccessToken,
	TokenResponse,
} from "./eightsleep_api/model/index.ts";
import { openKv } from "./kv.ts";
import { createSession } from "./session.ts";

Deno.test("GET /api/state handles expired credentials and unavailable upstream", async () => {
	const previousKvPath = Deno.env.get("DENO_KV_PATH");
	Deno.env.set("DENO_KV_PATH", ":memory:");
	const kv = await openKv();
	const fetch = globalThis.fetch;
	const token = {
		userId: "sleeper",
		access_token: "mock-token",
		token_type: "Bearer",
		refresh_token: "mock-refresh",
		expires_in: 3_600,
	};
	const expiredToken: AccessToken = { ...token, expires_at: 0 };
	const app = new App<State>().get("/api/state", handler.GET);
	const request = app.handler();

	try {
		const session = await createSession(
			{ username: "sleeper@example.com", password: "example" },
			expiredToken,
		);
		const get = () =>
			request(
				new Request("http://localhost/api/state", {
					headers: { Cookie: `SESSION=${session}` },
				}),
			);

		globalThis.fetch = () =>
			Promise.resolve(new Response(null, { status: 400 }));
		assertEquals((await get()).status, 401);

		globalThis.fetch = () =>
			Promise.reject(new TypeError("network disconnected"));
		assertEquals((await get()).status, 502);

		globalThis.fetch = (input) =>
			Promise.resolve(
				String(input).endsWith("/tokens")
					? Response.json(TokenResponse.parse(token))
					: new Response(null, { status: 403 }),
			);
		assertEquals((await get()).status, 401);
	} finally {
		globalThis.fetch = fetch;
		kv.close();
		if (previousKvPath === undefined) {
			Deno.env.delete("DENO_KV_PATH");
		} else {
			Deno.env.set("DENO_KV_PATH", previousKvPath);
		}
	}
});
