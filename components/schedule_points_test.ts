import { assert, assertEquals } from "@std/assert";
import { DEFAULT_SCHEDULE } from "./presets.ts";
import {
	editableTimes,
	GRAPH_MAX_TEMPERATURE,
	GRAPH_MIN_TEMPERATURE,
	gradientColdFraction,
	MAX_POINTS,
	nextPoint,
	pointBetween,
	type Schedule,
	snapTemperature,
} from "./schedule_points.ts";

Deno.test("start and end can extend the preset window and stay ordered", () => {
	const startTimes = editableTimes(DEFAULT_SCHEDULE, 0);
	const endTimes = editableTimes(DEFAULT_SCHEDULE, DEFAULT_SCHEDULE.length - 1);

	assert(startTimes.includes("20:30"));
	assertEquals(startTimes.at(-1), "23:45");
	assert(endTimes.includes("10:15"));
	assertEquals(endTimes[0], "06:15");
});

Deno.test("time options straddle midnight and keep the original off-grid time", () => {
	const schedule: Schedule = [
		["23:42", 18],
		["00:08", 19],
		["00:31", 20],
	];
	assertEquals(editableTimes(schedule, 1), [
		"23:45",
		"00:00",
		"00:08",
		"00:15",
		"00:30",
	]);
});

Deno.test("new points snap to a free quarter hour and stay between neighbors", () => {
	assertEquals(pointBetween(["23:45", 16], ["00:15", 18]), ["00:00", 17]);
	assertEquals(pointBetween(["23:57", 16], ["00:01", 20]), ["00:00", 19]);
	assertEquals(pointBetween(["23:59", 16], ["00:00", 18]), null);
});

Deno.test("Add point uses the widest eligible gap and respects the point limit", () => {
	assertEquals(
		nextPoint([
			["22:00", 17],
			["22:15", 18],
			["23:15", 20],
		]),
		{
			index: 2,
			point: ["22:45", 19],
		},
	);
	assertEquals(
		nextPoint([
			["22:00", 17],
			["22:15", 18],
		]),
		null,
	);
	assertEquals(nextPoint([["11:58", 18]]), { index: 0, point: ["11:45", 18] });
	assertEquals(
		nextPoint(Array<Schedule[number]>(MAX_POINTS).fill(["22:00", 17])),
		null,
	);
});

Deno.test("temperatures snap to half degrees within the graph range", () => {
	assertEquals(snapTemperature(22.3), 22.5);
	assertEquals(snapTemperature(0), GRAPH_MIN_TEMPERATURE);
	assertEquals(snapTemperature(44), GRAPH_MAX_TEMPERATURE);
});

Deno.test("gradient spans the graph and distinguishes the Cold preset temperatures", () => {
	assertEquals(gradientColdFraction(GRAPH_MAX_TEMPERATURE), 0);
	assertEquals(gradientColdFraction(GRAPH_MIN_TEMPERATURE), 1);
	assertEquals(gradientColdFraction(0), 1);
	assertEquals(gradientColdFraction(44), 0);
	assert(gradientColdFraction(16) > gradientColdFraction(17.5));
	assert(gradientColdFraction(17.5) > gradientColdFraction(19));
});
