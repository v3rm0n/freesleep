import type { HeatingState } from "./state.ts";

const MINUTES_PER_DAY = 24 * 60;
const NOON = 12 * 60;

export const wallClockTime = (date: Date, timeZone: string): string =>
	new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(date);

const minuteOfDay = (time: string): number => {
	const [hours, minutes] = time.split(":").map(Number);
	return hours * 60 + minutes;
};

// Before-noon points belong to the following morning on the graph.
export const nightMinutes = (time: string): number => {
	const minutes = minuteOfDay(time);
	return minutes < NOON ? minutes + MINUTES_PER_DAY : minutes;
};

// Older clients anchored points to dates in the browser's timezone and sent
// ISO instants. Recover the pod's wall time using each date's historical offset.
export const wallClockSchedule = (
	levels: readonly HeatingState[],
	timeZone: string,
): HeatingState[] =>
	levels
		.map(({ time, level }) => ({
			time: time.length === 5 ? time : wallClockTime(new Date(time), timeZone),
			level,
		}))
		.sort((a, b) => nightMinutes(a.time) - nightMinutes(b.time));

/** Use the latest scheduled point within the evening-to-morning window. */
export const activeHeatingState = (
	levels: readonly HeatingState[],
	now: Date,
	timeZone: string,
): HeatingState | null => {
	if (levels.length === 0) return null;
	const ordered = wallClockSchedule(levels, timeZone);
	const minute = nightMinutes(wallClockTime(now, timeZone));
	if (minute > nightMinutes(ordered[ordered.length - 1].time)) return null;

	let active: HeatingState | null = null;
	for (const point of ordered) {
		if (nightMinutes(point.time) > minute) break;
		active = point;
	}
	return active;
};
