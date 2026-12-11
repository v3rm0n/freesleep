import {
	type Credentials,
	credentialsKey,
	decodeCredentials,
} from "../credentials.ts";
import { openKv } from "../kv.ts";
import { type SessionId, sessionFingerprint } from "../session.ts";
import * as http from "./http.ts";
import { AccessToken } from "./model/index.ts";

const CLIENT_ID = "0894c7f33bb94800a03f1f4df13a4f38";
const CLIENT_SECRET =
	"f0954a3ed5763ba3d06834c73731a32f15f168f47d4f164751275def86db0c76";

// Refresh this long before the token expires so requests already in flight
// don't race the deadline.
const EXPIRY_MARGIN_MS = 60_000;

export const accessTokenKey = (id: SessionId): Deno.KvKey => [
	"accessToken",
	id,
];

interface CachedToken {
	token: AccessToken;
	versionstamp: string;
}

const pendingTokens = new Map<SessionId, Promise<CachedToken>>();

/**
 * Exchanges Eight Sleep credentials for an access token. Throws
 * `EightSleepApiError` (status 401) when Eight Sleep rejects them.
 */
export const requestAccessToken = (
	credentials: Credentials,
): Promise<AccessToken> =>
	http.login({
		client_id: Deno.env.get("EIGHTSLEEP_CLIENT_ID") ?? CLIENT_ID,
		client_secret: Deno.env.get("EIGHTSLEEP_CLIENT_SECRET") ?? CLIENT_SECRET,
		grant_type: "password",
		username: credentials.username,
		password: credentials.password,
	});

const loadAccessToken = async (
	id: SessionId,
	rejected?: string,
): Promise<CachedToken> => {
	const db = await openKv();
	const key = accessTokenKey(id);
	const entry = await db.get(key);
	const cached = AccessToken.safeParse(entry.value);
	if (entry.versionstamp !== null && cached.success) {
		if (entry.versionstamp === rejected) {
			// A delayed 401 must never delete a token another request has refreshed.
			await db.atomic().check(entry).delete(key).commit();
		} else if (Date.now() + EXPIRY_MARGIN_MS < cached.data.expires_at) {
			return { token: cached.data, versionstamp: entry.versionstamp };
		}
	}
	const credentials = await db.get(credentialsKey(id));
	if (credentials.value === null) {
		throw new Error(
			`No credentials stored for session ${await sessionFingerprint(id)}`,
		);
	}
	const accessToken = await requestAccessToken(
		await decodeCredentials(credentials.value),
	);
	// Logging out or replacing the session while login is in flight must not
	// leave a token behind for the deleted session.
	const stored = await db
		.atomic()
		.check(credentials)
		.set(key, accessToken)
		.commit();
	if (!stored.ok) {
		throw new Error(
			`Credentials changed for session ${await sessionFingerprint(id)}`,
		);
	}
	return { token: accessToken, versionstamp: stored.versionstamp };
};

const resolveAccessToken = async (
	id: SessionId,
	rejected?: string,
): Promise<CachedToken> => {
	const pending = pendingTokens.get(id);
	if (pending) {
		const token = await pending;
		if (token.versionstamp !== rejected) {
			return token;
		}
		// The pending lookup may have returned the same cached token we rejected.
		return resolveAccessToken(id, rejected);
	}
	const lookup = loadAccessToken(id, rejected).finally(() =>
		pendingTokens.delete(id),
	);
	pendingTokens.set(id, lookup);
	return lookup;
};

/** Retries an authenticated Eight Sleep operation once after a 401. */
export const withAccessToken = async <T>(
	id: SessionId,
	operation: (token: AccessToken) => Promise<T>,
): Promise<T> => {
	const cached = await resolveAccessToken(id);
	try {
		return await operation(cached.token);
	} catch (error) {
		if (!(error instanceof http.EightSleepApiError) || error.status !== 401) {
			throw error;
		}
	}
	const refreshed = await resolveAccessToken(id, cached.versionstamp);
	return operation(refreshed.token);
};
