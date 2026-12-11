import { assertEquals, assertNotEquals } from "@std/assert";
import { sessionFingerprint } from "./session.ts";

Deno.test("Session fingerprint is a stable truncated SHA-256 digest", async () => {
	const id = "00000000-0000-4000-8000-000000000001";
	const fingerprint = await sessionFingerprint(id);
	assertEquals(fingerprint, "11e594f48195");
	assertNotEquals(
		await sessionFingerprint("00000000-0000-4000-8000-000000000002"),
		fingerprint,
	);
});
