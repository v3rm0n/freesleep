import { assertEquals, assertRejects } from "@std/assert";
import fixture from "../fixtures/device.json" with { type: "json" };
import { EightSleepApiError } from "./eightsleep_api/http.ts";
import type { AccessToken } from "./eightsleep_api/model/index.ts";
import {
	CurrentState,
	getCurrentState,
	setCurrentHeatingLevel,
} from "./state.ts";

const tokenFor = (userId: string): AccessToken => ({
	access_token: "test-token",
	token_type: "Bearer",
	expires_in: 3600,
	expires_at: 0,
	refresh_token: "test-refresh-token",
	userId,
});

Deno.test("reuses each user's device ID while fetching fresh online status", async () => {
	const originalFetch = globalThis.fetch;
	const paths: string[] = [];
	let online = true;
	globalThis.fetch = async (input) => {
		const path = new URL(String(input)).pathname;
		paths.push(path);
		if (path.endsWith("/current-device")) {
			return Response.json({
				id: path.split("/")[3],
				side: "left",
				timeZone: "UTC",
				specialization: "",
			});
		}
		return Response.json({ result: { ...fixture.result, online } });
	};
	try {
		const first = tokenFor("first-user");
		const [state] = await Promise.all([
			getCurrentState(first),
			getCurrentState(first),
		]);
		assertEquals(CurrentState.parse(state).online, true);
		online = false;
		assertEquals((await getCurrentState(first)).online, false);
		await getCurrentState(tokenFor("second-user"));
		assertEquals(paths, [
			"/v1/users/first-user/current-device",
			"/v1/devices/first-user",
			"/v1/devices/first-user",
			"/v1/devices/first-user",
			"/v1/users/second-user/current-device",
			"/v1/devices/second-user",
		]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

Deno.test("retries device discovery after a rejected lookup, a device 404 or a failed write", async () => {
	const originalFetch = globalThis.fetch;
	const token = tokenFor("retry-user");
	const paths: string[] = [];
	let lookups = 0;
	globalThis.fetch = async (input, init) => {
		const path = new URL(String(input)).pathname;
		paths.push(path);
		if (path.endsWith("/current-device")) {
			lookups++;
			if (lookups === 1) return new Response(null, { status: 500 });
			return Response.json({
				id: lookups === 2 ? "old-pod" : "replacement-pod",
				side: "left",
				timeZone: "UTC",
				specialization: "",
			});
		}
		if (path.endsWith("/old-pod")) return new Response(null, { status: 404 });
		if (init?.method === "PUT") throw new Error("Network unavailable");
		return Response.json(fixture);
	};
	try {
		await assertRejects(
			() => getCurrentState(token),
			EightSleepApiError,
			"500",
		);
		await assertRejects(
			() => getCurrentState(token),
			EightSleepApiError,
			"404",
		);
		await getCurrentState(token);
		await assertRejects(
			() => setCurrentHeatingLevel(token, "side-user", -50),
			Error,
			"Network unavailable",
		);
		await getCurrentState(token);
		assertEquals(paths, [
			"/v1/users/retry-user/current-device",
			"/v1/users/retry-user/current-device",
			"/v1/devices/old-pod",
			"/v1/users/retry-user/current-device",
			"/v1/devices/replacement-pod",
			"/v1/users/side-user/temperature",
			"/v1/users/retry-user/current-device",
			"/v1/devices/replacement-pod",
		]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
