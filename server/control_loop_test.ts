import { assertEquals } from "@std/assert";
import { controlLoop } from "./control_loop.ts";
import { credentialsKey } from "./credentials.ts";
import type { AccessToken } from "./eightsleep_api/model/index.ts";
import { openKv } from "./kv.ts";
import { wallClockTime } from "./schedule.ts";
import { createSession, removeSession } from "./session.ts";
import {
	expectedStateKey,
	getCurrentState,
	getExpectedState,
	setSideExpectedState,
} from "./state.ts";

const accessToken: AccessToken = {
	userId: "left-user",
	access_token: "mock-token",
	token_type: "Bearer",
	refresh_token: "mock-refresh",
	expires_at: Date.now() + 3_600_000,
	expires_in: 3_600,
};

Deno.test("control loop updates active level zero and continues after a side fails", async () => {
	const previousKvPath = Deno.env.get("DENO_KV_PATH");
	Deno.env.set("DENO_KV_PATH", ":memory:");
	const kv = await openKv();
	const fetch = globalThis.fetch;
	const updates: [string, number][] = [];
	let leftActive = true;
	let solo = false;
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith("/current-device")) {
			return Response.json({
				id: "pod",
				side: solo ? "solo" : "left",
				timeZone: "UTC",
			});
		}
		if (url.pathname.endsWith("/devices/pod")) {
			return Response.json({
				result: {
					leftUserId: "left-user",
					leftHeatingLevel: 0,
					leftTargetHeatingLevel: 0,
					leftNowHeating: false,
					leftKelvin: { active: leftActive },
					rightUserId: solo ? null : "right-user",
					rightHeatingLevel: 0,
					rightTargetHeatingLevel: 0,
					rightKelvin: { currentActivity: "manual" },
				},
			});
		}
		const user = url.pathname.split("/")[3];
		const { currentLevel } = JSON.parse(String(init?.body));
		updates.push([user, currentLevel]);
		return new Response(null, { status: user === "left-user" ? 502 : 200 });
	};

	try {
		const credentials = {
			username: "Sleeper@Example.com",
			password: "example",
		};
		// Seed a session created by a version which used the original spelling.
		const legacyId = crypto.randomUUID();
		const left = {
			levels: [
				{ time: "12:00", level: -20 },
				{ time: "11:59", level: -20 },
			],
		};
		const right = {
			levels: [
				{ time: "12:00", level: -30 },
				{ time: "11:59", level: -30 },
			],
		};
		await kv.set(["sessions", credentials.username], legacyId);
		await kv.set(credentialsKey(legacyId), credentials);
		await kv.set(expectedStateKey(legacyId), { left, right });

		const session = await createSession(
			{ ...credentials, username: " sleeper@example.COM " },
			accessToken,
		);
		const replacement = await createSession(credentials, accessToken);
		assertEquals(await getExpectedState(replacement), { left, right });
		assertEquals((await kv.get(credentialsKey(session))).value, null);
		assertEquals((await kv.get(credentialsKey(legacyId))).value, null);

		await controlLoop();
		assertEquals(updates.splice(0), [
			["left-user", -20],
			["right-user", -30],
		]);

		leftActive = false;
		await controlLoop();
		assertEquals(updates.splice(0), [["right-user", -30]]);

		leftActive = true;
		solo = true;
		const state = await getCurrentState(accessToken);
		assertEquals(state.soloSide, "left");
		assertEquals(state.left, state.right);
		await controlLoop();
		assertEquals(updates, [["left-user", -20]]);

		await removeSession(replacement);
		assertEquals(
			(await kv.get(["sessions", "sleeper@example.com"])).value,
			null,
		);
		assertEquals(
			await setSideExpectedState(replacement, "left", {
				levels: [{ time: wallClockTime(new Date(), "UTC"), level: -20 }],
			}),
			false,
		);
		assertEquals(await getExpectedState(replacement), null);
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
