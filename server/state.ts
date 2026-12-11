import * as z from "zod/v4";
import { credentialsKey } from "./credentials.ts";
import * as http from "./eightsleep_api/http.ts";
import {
	type AccessToken,
	type CurrentDevice,
	type Device,
	HeatingLevel,
	Side,
	UserId,
} from "./eightsleep_api/model/index.ts";
import { openKv } from "./kv.ts";
import { type SessionId, sessionFingerprint } from "./session.ts";

// The graph allows 12 points per side; this only guards the 64 KiB KV value
// limit against oversized API requests.
export const MAX_SCHEDULE_POINTS = 100;

const HeatingState = z.object({
	level: HeatingLevel,
	time: z.union([
		z.iso.time({ precision: -1 }),
		z.iso.datetime({ offset: true }),
	]),
});

export type HeatingState = z.infer<typeof HeatingState>;

const CurrentStateSide = z.object({
	userId: UserId,
	isHeating: z.boolean(),
	currentLevel: HeatingState,
	targetLevel: HeatingState,
});

export type CurrentStateSide = z.infer<typeof CurrentStateSide>;

export const CurrentState = z.strictObject({
	online: z.boolean(),
	left: CurrentStateSide.nullable(),
	right: CurrentStateSide.nullable(),
	timeZone: z.string(),
	soloSide: Side.nullable(),
});

export type CurrentState = z.infer<typeof CurrentState>;

export const ExpectedStateSide = z.object({
	levels: z.array(HeatingState).max(MAX_SCHEDULE_POINTS),
});

export type ExpectedStateSide = z.infer<typeof ExpectedStateSide>;

export const ExpectedState = z.object({
	left: ExpectedStateSide,
	right: ExpectedStateSide,
});

export type ExpectedState = z.infer<typeof ExpectedState>;

export const expectedStateKey = (id: SessionId): Deno.KvKey => [
	"expectedState",
	id,
];

const readSide = (
	device: Device,
	side: Side,
	time: string,
	soloUserId?: UserId,
): CurrentStateSide | null => {
	const kelvin = device[`${side}Kelvin`];
	const userId = device[`${side}UserId`] || soloUserId;
	const current = device[`${side}HeatingLevel`] ?? kelvin?.level;
	const target =
		device[`${side}TargetHeatingLevel`] ?? kelvin?.currentTargetLevel;
	if (!userId || current == null || target == null) return null;

	const activity = kelvin?.currentActivity;
	const isHeating =
		kelvin?.active ??
		(activity ? activity !== "off" : (device[`${side}NowHeating`] ?? false));
	return {
		userId,
		isHeating,
		currentLevel: { level: current, time },
		targetLevel: { level: target, time },
	};
};

const DEVICE_CACHE_TTL_MS = 15 * 60_000;

interface CachedDevice {
	lookup: Promise<CurrentDevice>;
	expiresAt: number;
	sidesKey?: string;
}

// Keep the in-flight lookup too so concurrent ticks and UI requests share it.
const currentDevices = new Map<UserId, CachedDevice>();

const invalidateDeviceId = (
	userId: UserId,
	entry: CachedDevice | undefined,
) => {
	if (entry && currentDevices.get(userId) === entry) {
		currentDevices.delete(userId);
	}
};

const getDevice = async (
	accessToken: AccessToken,
): Promise<{ currentDevice: CurrentDevice; device: Device }> => {
	const { userId } = accessToken;
	const now = Date.now();
	let entry = currentDevices.get(userId);
	if (!entry || now >= entry.expiresAt) {
		entry = {
			lookup: http.currentDevice(userId, accessToken),
			expiresAt: now + DEVICE_CACHE_TTL_MS,
		};
		currentDevices.set(userId, entry);
	}
	try {
		let currentDevice = await entry.lookup;
		const device = await http.device(currentDevice.id, accessToken);
		const sidesKey = `${device.leftUserId ?? ""}:${device.rightUserId ?? ""}`;
		if (entry.sidesKey !== undefined && entry.sidesKey !== sidesKey) {
			const refreshed: CachedDevice = {
				lookup: http.currentDevice(userId, accessToken),
				expiresAt: Date.now() + DEVICE_CACHE_TTL_MS,
				sidesKey,
			};
			currentDevices.set(userId, refreshed);
			try {
				currentDevice = await refreshed.lookup;
			} catch (error) {
				invalidateDeviceId(userId, refreshed);
				throw error;
			}
		} else {
			entry.sidesKey = sidesKey;
		}
		return { currentDevice, device };
	} catch (error) {
		invalidateDeviceId(userId, entry);
		throw error;
	}
};

export const getCurrentState = async (
	accessToken: AccessToken,
): Promise<CurrentState> => {
	const { currentDevice, device } = await getDevice(accessToken);
	const time = new Date().toISOString();
	const online = device.online ?? true;
	const timeZone = device.timezone || currentDevice.timeZone || "UTC";

	if (currentDevice.side === "solo") {
		// Temperature updates are addressed to the sleeper's user ID. Treat a
		// solo pod as one control and use the schedule for its assigned side.
		const left =
			!device.leftUserId || device.leftUserId === accessToken.userId
				? readSide(device, "left", time, accessToken.userId)
				: null;
		const right =
			!device.rightUserId || device.rightUserId === accessToken.userId
				? readSide(device, "right", time, accessToken.userId)
				: null;
		const soloSide =
			right &&
			(!left ||
				(device.rightUserId === accessToken.userId &&
					device.leftUserId !== accessToken.userId))
				? "right"
				: "left";
		const reading = soloSide === "left" ? left : right;
		return { online, left: reading, right: reading, timeZone, soloSide };
	}

	return {
		online,
		left: readSide(device, "left", time),
		right: readSide(device, "right", time),
		timeZone,
		soloSide: null,
	};
};

export const setCurrentHeatingLevel = async (
	accessToken: AccessToken,
	userId: UserId,
	level: HeatingLevel,
): Promise<void> => {
	const lookup = currentDevices.get(accessToken.userId);
	try {
		await http.setTemperature(userId, level, accessToken);
	} catch (error) {
		invalidateDeviceId(accessToken.userId, lookup);
		throw error;
	}
};

export const getExpectedState = async (
	id: SessionId,
): Promise<ExpectedState | null> => {
	const db = await openKv();
	const { value } = await db.get(expectedStateKey(id));
	return value === null ? null : ExpectedState.parse(value);
};

const EMPTY_SIDE: ExpectedStateSide = { levels: [] };

// Retries for optimistic KV transactions that lose against a concurrent write.
const MAX_ATTEMPTS = 5;

/**
 * Replaces one side's schedule and leaves the other side untouched (a side
 * that was never drawn stays empty).
 */
export const setSideExpectedState = async (
	id: SessionId,
	side: Side,
	state: ExpectedStateSide,
): Promise<boolean> => {
	const db = await openKv();
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const [credentials, entry] = await db.getMany([
			credentialsKey(id),
			expectedStateKey(id),
		]);
		if (credentials.value === null) return false;
		const current =
			entry.value === null
				? { left: EMPTY_SIDE, right: EMPTY_SIDE }
				: ExpectedState.parse(entry.value);
		const result = await db
			.atomic()
			.check(credentials, entry)
			.set(expectedStateKey(id), { ...current, [side]: state })
			.commit();
		if (result.ok) {
			return true;
		}
	}
	throw new Error(
		`Could not save the schedule for session ${await sessionFingerprint(id)}: too many concurrent updates`,
	);
};
