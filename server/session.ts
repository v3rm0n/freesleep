import * as z from "zod/v4";
import { type Credentials, credentialsKey } from "./credentials.ts";
import { accessTokenKey } from "./eightsleep_api/access_token.ts";
import type { AccessToken } from "./eightsleep_api/model/index.ts";
import { openKv } from "./kv.ts";
import { expectedStateKey } from "./state.ts";

export const SessionId = z.uuid();

export type SessionId = z.infer<typeof SessionId>;

const normalizeUsername = (username: string): string =>
	username.trim().toLowerCase();

const sessionKey = (username: string): Deno.KvKey => ["sessions", username];

// Retries for optimistic KV transactions that lose against a concurrent write.
const MAX_ATTEMPTS = 5;

/**
 * Creates a session for credentials that Eight Sleep has already accepted.
 *
 * A user has at most one session: an existing session for the same username is
 * replaced and its schedule carried over. Everything is written in a single
 * atomic transaction checked against the username mapping, so a concurrent
 * login or a crash half-way cannot leave credentials behind without a session.
 */
export const createSession = async (
	credentials: Credentials,
	accessToken: AccessToken,
): Promise<SessionId> => {
	const db = await openKv();
	const username = normalizeUsername(credentials.username);
	const key = sessionKey(username);
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const id = SessionId.parse(crypto.randomUUID());
		const existing = await db.get<SessionId>(key);
		const tx = db
			.atomic()
			.check(existing)
			.set(key, id)
			.set(credentialsKey(id), credentials)
			.set(accessTokenKey(id), accessToken);
		const previousIds = new Set<SessionId>();
		if (existing.value !== null) previousIds.add(existing.value);

		// Older versions used the original spelling as the key. Retire those
		// sessions too, keeping the most recently saved schedule if several exist.
		for await (const entry of db.list<SessionId>({ prefix: ["sessions"] })) {
			const storedUsername = entry.key[1];
			if (
				typeof storedUsername === "string" &&
				storedUsername !== username &&
				normalizeUsername(storedUsername) === username
			) {
				tx.check(entry).delete(entry.key);
				previousIds.add(entry.value);
			}
		}

		let latestSchedule: Deno.KvEntryMaybe<unknown> | undefined;
		for (const previousId of previousIds) {
			const schedule = await db.get(expectedStateKey(previousId));
			tx.check(schedule)
				.delete(credentialsKey(previousId))
				.delete(accessTokenKey(previousId))
				.delete(schedule.key);
			if (
				schedule.versionstamp !== null &&
				(!latestSchedule?.versionstamp ||
					schedule.versionstamp > latestSchedule.versionstamp)
			) {
				latestSchedule = schedule;
			}
		}
		if (latestSchedule) tx.set(expectedStateKey(id), latestSchedule.value);

		if ((await tx.commit()).ok) {
			return id;
		}
	}
	throw new Error(
		`Could not create a session for ${credentials.username}: too many concurrent logins`,
	);
};

/**
 * Deletes a session together with its credentials, access token and schedule.
 * The username mapping is only cleared while it still points at this session,
 * so logging out a replaced session cannot log out the one that replaced it.
 */
export const removeSession = async (id: SessionId): Promise<void> => {
	const db = await openKv();
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const credentials = await db.get<Credentials>(credentialsKey(id));
		const tx = db
			.atomic()
			.check(credentials)
			.delete(credentialsKey(id))
			.delete(accessTokenKey(id))
			.delete(expectedStateKey(id));
		if (credentials.value !== null) {
			const username = credentials.value.username;
			for (const candidate of new Set([
				normalizeUsername(username),
				username,
			])) {
				const mapping = await db.get<SessionId>(sessionKey(candidate));
				if (mapping.value === id) {
					tx.check(mapping).delete(mapping.key);
				}
			}
		}
		if ((await tx.commit()).ok) {
			return;
		}
	}
	throw new Error(
		`Could not remove session ${id}: too many concurrent updates`,
	);
};
