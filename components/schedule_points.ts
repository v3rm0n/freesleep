import { minimumTemperature } from "../server/constants.ts";

export type Time = string;
export type Temperature = number;
export type Schedule = [Time, Temperature][];

// The schedule's local clock runs from noon through the following morning.
export const NIGHT_CROSSOVER_HOUR = 12;
const MINUTES_PER_DAY = 24 * 60;
const NIGHT_START = NIGHT_CROSSOVER_HOUR * 60;
const TIME_STEP = 15;

export const MIN_POINTS = 2;
export const MAX_POINTS = 12;

// The pod can reach 44 °C. The editor offers the sleeping range.
export const GRAPH_MIN_TEMPERATURE = minimumTemperature;
export const GRAPH_MAX_TEMPERATURE = 30;

const pad2 = (n: number) => n.toString().padStart(2, "0");

export const formatTime = (date: Date): Time =>
	`${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

export const formatTemperature = (temperature: Temperature): string =>
	`${Math.round(temperature * 10) / 10}°`;

export const nightMinutes = (time: Time): number => {
	const [hours, minutes] = time.split(":").map(Number);
	const minute = hours * 60 + minutes;
	return minute < NIGHT_START ? minute + MINUTES_PER_DAY : minute;
};

const minutesToTime = (minutes: number): Time => {
	const wrapped = minutes % MINUTES_PER_DAY;
	return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
};

export const clampTemperature = (temperature: number) =>
	Math.max(GRAPH_MIN_TEMPERATURE, Math.min(GRAPH_MAX_TEMPERATURE, temperature));

export const snapTemperature = (temperature: number): number =>
	clampTemperature(Math.round(temperature * 2) / 2);

export const gradientColdFraction = (temperature: number): number =>
	(GRAPH_MAX_TEMPERATURE - clampTemperature(temperature)) /
	(GRAPH_MAX_TEMPERATURE - GRAPH_MIN_TEMPERATURE);

const roundUpToStep = (minutes: number) =>
	Math.ceil(minutes / TIME_STEP) * TIME_STEP;

export const editableTimes = (schedule: Schedule, index: number): Time[] => {
	const previous = schedule[index - 1];
	const next = schedule[index + 1];
	const start = previous ? nightMinutes(previous[0]) + 1 : NIGHT_START;
	const end = next
		? nightMinutes(next[0]) - 1
		: NIGHT_START + MINUTES_PER_DAY - 1;
	const current = nightMinutes(schedule[index][0]);
	const times = new Set([current]); // Preserve existing off-grid points.
	for (let minute = roundUpToStep(start); minute <= end; minute += TIME_STEP) {
		times.add(minute);
	}
	return [...times].sort((a, b) => a - b).map(minutesToTime);
};

type SchedulePoint = Schedule[number];

export const pointBetween = (
	before: SchedulePoint,
	after: SchedulePoint,
): SchedulePoint | null => {
	const start = nightMinutes(before[0]);
	const end = nightMinutes(after[0]);
	const first = roundUpToStep(start + 1);
	const last = Math.floor((end - 1) / TIME_STEP) * TIME_STEP;
	if (first > last) return null;
	const midpoint = Math.round((start + end) / (2 * TIME_STEP)) * TIME_STEP;
	const minute = Math.max(first, Math.min(last, midpoint));
	const interpolated =
		before[1] + ((minute - start) / (end - start)) * (after[1] - before[1]);
	return [minutesToTime(minute), snapTemperature(interpolated)];
};

export const nextPoint = (
	schedule: Schedule,
): { index: number; point: SchedulePoint } | null => {
	if (schedule.length >= MAX_POINTS) return null;
	if (schedule.length === 1) {
		const [time, temperature] = schedule[0];
		const times = editableTimes(schedule, 0);
		const index = times.indexOf(time);
		const next = times[index + 1];
		return next
			? { index: 1, point: [next, temperature] }
			: { index: 0, point: [times[index - 1], temperature] };
	}
	let insertion = null;
	let widestGap = 0;
	for (let index = 1; index < schedule.length; index++) {
		const before = schedule[index - 1];
		const after = schedule[index];
		const gap = nightMinutes(after[0]) - nightMinutes(before[0]);
		if (gap <= widestGap) continue;
		const point = pointBetween(before, after);
		if (point) {
			insertion = { index, point };
			widestGap = gap;
		}
	}
	return insertion;
};
