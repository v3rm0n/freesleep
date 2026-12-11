import * as z from "zod/v4";
import { openKv } from "./kv.ts";
import type { SessionId } from "./session.ts";

export const Credentials = z.object({
	username: z.string().trim().pipe(z.email()),
	password: z.string().min(1),
});

export type Credentials = z.infer<typeof Credentials>;

const EncryptedCredentials = z.object({
	format: z.literal("aes-256-gcm-v1"),
	iv: z.instanceof(Uint8Array),
	ciphertext: z.instanceof(Uint8Array),
});

const loadEncryptionKey = async (): Promise<CryptoKey | null> => {
	const encoded = Deno.env.get("FREESLEEP_ENCRYPTION_KEY");
	if (encoded === undefined) {
		return null;
	}
	let bytes: Uint8Array<ArrayBuffer>;
	try {
		bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
	} catch {
		throw new Error(
			"FREESLEEP_ENCRYPTION_KEY must be 32 bytes encoded in base64",
		);
	}
	if (bytes.length !== 32) {
		throw new Error(
			"FREESLEEP_ENCRYPTION_KEY must be 32 bytes encoded in base64",
		);
	}
	return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);
};

export const encodeCredentials = async (credentials: Credentials) => {
	const key = await loadEncryptionKey();
	if (!key) {
		return credentials;
	}
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const plaintext = new TextEncoder().encode(JSON.stringify(credentials));
	const ciphertext = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		plaintext,
	);
	return {
		format: "aes-256-gcm-v1",
		iv,
		ciphertext: new Uint8Array(ciphertext),
	};
};

export const decodeCredentials = async (
	value: unknown,
): Promise<Credentials> => {
	const encrypted = EncryptedCredentials.safeParse(value);
	if (!encrypted.success) {
		return Credentials.parse(value);
	}
	const key = await loadEncryptionKey();
	if (!key) {
		throw new Error(
			"FREESLEEP_ENCRYPTION_KEY is required to read encrypted credentials",
		);
	}
	const { iv, ciphertext } = encrypted.data;
	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: new Uint8Array(iv) },
		key,
		new Uint8Array(ciphertext),
	);
	return Credentials.parse(JSON.parse(new TextDecoder().decode(plaintext)));
};

export const credentialsKey = (id: SessionId): Deno.KvKey => [
	"credentials",
	id,
];

export const hasCredentials = async (id: SessionId): Promise<boolean> => {
	const db = await openKv();
	const { value } = await db.get(credentialsKey(id));
	return value !== null;
};

/** Every stored credential; the session id is the last part of each key. */
export const allCredentials = async () => {
	const db = await openKv();
	return db.list({ prefix: ["credentials"] });
};
