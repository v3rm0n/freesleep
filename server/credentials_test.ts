import {
	assert,
	assertEquals,
	assertNotEquals,
	assertRejects,
} from "@std/assert";
import {
	Credentials,
	decodeCredentials,
	encodeCredentials,
} from "./credentials.ts";

Deno.test("Credentials support encrypted writes and legacy plaintext reads", async () => {
	const envName = "FREESLEEP_ENCRYPTION_KEY";
	const original = Deno.env.get(envName);
	const credentials = { username: "test@example.com", password: "pāssword" };
	try {
		Deno.env.delete(envName);
		assertEquals(await encodeCredentials(credentials), credentials);
		assertEquals(await decodeCredentials(credentials), credentials);

		Deno.env.set(envName, btoa("a".repeat(32)));
		const encrypted = await encodeCredentials(credentials);
		const encryptedAgain = await encodeCredentials(credentials);
		assert("ciphertext" in encrypted);
		assert("ciphertext" in encryptedAgain);
		assertNotEquals(encrypted.iv, encryptedAgain.iv);
		using db = await Deno.openKv(":memory:");
		await db.set(["encrypted"], encrypted);
		assertEquals(
			await decodeCredentials((await db.get(["encrypted"])).value),
			credentials,
		);
		assertEquals(await decodeCredentials(credentials), credentials);

		Deno.env.set(envName, btoa("b".repeat(32)));
		await assertRejects(() => decodeCredentials(encrypted), DOMException);
		Deno.env.delete(envName);
		await assertRejects(() => decodeCredentials(encrypted), Error, envName);
		Deno.env.set(envName, "");
		await assertRejects(() => encodeCredentials(credentials), Error, envName);
	} finally {
		if (original === undefined) {
			Deno.env.delete(envName);
		} else {
			Deno.env.set(envName, original);
		}
	}
});

Deno.test("credentials require a non-empty password", () => {
	const username = "sleeper@example.com";
	assertEquals(
		Credentials.safeParse({ username, password: "" }).success,
		false,
	);
	assertEquals(
		Credentials.safeParse({ username, password: "p" }).success,
		true,
	);
});
