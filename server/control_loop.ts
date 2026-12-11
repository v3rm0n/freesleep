import { allCredentials } from "./credentials.ts";
import { withAccessToken } from "./eightsleep_api/access_token.ts";
import { Side } from "./eightsleep_api/model/index.ts";
import { activeHeatingState } from "./schedule.ts";
import { SessionId, sessionFingerprint } from "./session.ts";
import {
	type CurrentStateSide,
	getCurrentState,
	getExpectedState,
	type HeatingState,
	setCurrentHeatingLevel,
} from "./state.ts";

/**
 * Brings every logged-in user's pod in line with their schedule. Runs once a
 * minute from `Deno.cron`. Each session is reconciled on its own so one user's
 * expired credentials or API error cannot stall the others.
 */
export const controlLoop = async () => {
	console.log("Starting control loop");
	const now = new Date();
	let sessions = 0;
	try {
		for await (const { key } of await allCredentials()) {
			const sessionId = SessionId.safeParse(key[1]);
			if (!sessionId.success) {
				console.warn("Skipping credentials with an invalid session key");
				continue;
			}
			sessions++;
			try {
				await reconcileSession(sessionId.data, now);
			} catch (error) {
				console.error(
					`Failed to reconcile session ${await sessionFingerprint(sessionId.data)}:`,
					error,
				);
			}
		}
	} catch (error) {
		console.error("Failed to list sessions:", error);
	}
	console.log(`Control loop finished (${sessions} sessions)`);
};

const reconcileSession = async (sessionId: SessionId, now: Date) => {
	const expectedState = await getExpectedState(sessionId);
	if (
		!expectedState ||
		Side.options.every((side) => !expectedState[side].levels.length)
	) {
		console.log(
			`No schedule set for session ${await sessionFingerprint(sessionId)}`,
		);
		return;
	}
	const currentState = await withAccessToken(sessionId, getCurrentState);
	if (!currentState.online) {
		console.log(
			`Pod offline for session ${await sessionFingerprint(sessionId)}`,
		);
		return;
	}
	const sides = currentState.soloSide ? [currentState.soloSide] : Side.options;
	for (const side of sides) {
		try {
			const current = currentState[side];
			const expected = activeHeatingState(
				expectedState[side].levels,
				now,
				currentState.timeZone,
			);
			if (current && expected) {
				await reconcileSide(sessionId, side, current, expected);
			}
		} catch (error) {
			console.error(
				`Failed to reconcile ${side} side for session ${await sessionFingerprint(sessionId)}:`,
				error,
			);
		}
	}
};

const reconcileSide = async (
	sessionId: SessionId,
	side: Side,
	current: CurrentStateSide,
	expected: HeatingState,
) => {
	const label = `${side} side (${current.userId})`;
	if (!current.isHeating) {
		console.log(`Heating is off for ${label}`);
		return;
	}
	const target = current.targetLevel.level;
	if (target === expected.level) {
		console.log(`Already at level ${target} for ${label}`);
		return;
	}
	console.log(`Setting ${label} from level ${target} to ${expected.level}`);
	await withAccessToken(sessionId, (token) =>
		setCurrentHeatingLevel(token, current.userId, expected.level),
	);
};
