import type * as paper from "paper";
import { useEffect, useRef } from "preact/hooks";
import { minimumTemperature } from "../server/constants.ts";
import { nightMinutes } from "../server/schedule.ts";

export { nightMinutes } from "../server/schedule.ts";

import { usePaper } from "./Paper.tsx";
import type { Theme } from "./theme.ts";

export type Time = string;
export type Temperature = number;

/** A side's schedule: a wall-clock time and a temperature per point. */
export type Schedule = [Time, Temperature][];

export interface NowMarker {
	time: Time;
	temperature: Temperature;
}

interface GraphProps {
	data: Schedule;
	onChange?: (data: Schedule) => void;
	/** Live reading: where we are in the night and the pod's current temperature. */
	now?: NowMarker;
	theme?: Theme;
	/** What the schedule belongs to (e.g. "Left side"), for assistive technology. */
	label?: string;
}

const MINUTES_PER_DAY = 24 * 60;

const pad2 = (n: number) => n.toString().padStart(2, "0");

const minutesToTime = (mins: number): Time => {
	const wrapped =
		((Math.round(mins) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
	return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
};

export const MIN_POINTS = 2;
export const MAX_POINTS = 12;

// The scene is authored in a fixed 400×300 space and scaled to the canvas.
const SCENE_WIDTH = 400;
const SCENE_HEIGHT = 300;
const AXIS_LEFT_X = 25;
const AXIS_RIGHT_X = 375;
const AXIS_TOP_Y = 30;
const AXIS_BOTTOM_Y = 275;

// Temperature range the graph can display. Eight Sleep levels reach 44 °C, but
// the UI deliberately offers the sleeping range only.
export const GRAPH_MIN_TEMPERATURE = minimumTemperature;
export const GRAPH_MAX_TEMPERATURE = 30;
const GRAPH_TEMPERATURE_SPAN = GRAPH_MAX_TEMPERATURE - GRAPH_MIN_TEMPERATURE;
const AXIS_HEIGHT = AXIS_BOTTOM_Y - AXIS_TOP_Y;

export const clampTemperature = (t: number) =>
	Math.max(GRAPH_MIN_TEMPERATURE, Math.min(GRAPH_MAX_TEMPERATURE, t));
const snapTemperature = (t: number) => Math.round(t * 2) / 2; // 0.5°C steps
const roundTemperature = (t: number) => Math.round(t * 10) / 10;

/** Formats a temperature for display, e.g. "16.5°". */
export const formatTemperature = (t: Temperature): string =>
	`${roundTemperature(t)}°`;
const temperatureToY = (temp: number): number =>
	AXIS_BOTTOM_Y -
	((clampTemperature(temp) - GRAPH_MIN_TEMPERATURE) / GRAPH_TEMPERATURE_SPAN) *
		AXIS_HEIGHT;
const yToTemperature = (y: number): number =>
	GRAPH_MIN_TEMPERATURE +
	((AXIS_BOTTOM_Y - y) / AXIS_HEIGHT) * GRAPH_TEMPERATURE_SPAN;

// Horizontal gridlines (and their labels) within the displayed range.
const GRID_TEMPERATURES = [15, 20, 25, 30];

// Below this (unscaled) y the fill/line gradient is fully "cold".
const GRADIENT_COLD_Y = 170;
// Double-clicking within this (unscaled) distance of a handle removes it.
const REMOVE_HIT_DISTANCE = 16;
const TAP_DISTANCE = 8;
const DOUBLE_TAP_DISTANCE = 24;
const DOUBLE_TAP_MS = 350;

interface TouchPoint {
	id: number;
	x: number;
	y: number;
	time: number;
}

const touchDistance = (a: TouchPoint, b: TouchPoint): number =>
	Math.hypot(a.x - b.x, a.y - b.y);

const touchPoint = (event: PointerEvent): TouchPoint => ({
	id: event.pointerId,
	x: event.clientX,
	y: event.clientY,
	time: event.timeStamp,
});

/** Evenly spaced x positions for `count` schedule points. */
const getXPositions = (count: number): number[] => {
	if (count === 1) return [SCENE_WIDTH / 2];
	const spacing = (AXIS_RIGHT_X - AXIS_LEFT_X) / (count - 1);
	return Array.from({ length: count }, (_, i) => AXIS_LEFT_X + i * spacing);
};

/** Index of the position closest to `x`. */
const nearestIndex = (positions: number[], x: number): number => {
	let nearest = 0;
	for (let i = 1; i < positions.length; i++) {
		if (Math.abs(positions[i] - x) < Math.abs(positions[nearest] - x)) {
			nearest = i;
		}
	}
	return nearest;
};

interface Palette {
	grid: paper.Color;
	axis: paper.Color;
	axisLabel: paper.Color;
	timeLabel: paper.Color;
	tempLabel: paper.Color;
	nodeFill: paper.Color;
	nodeStroke: paper.Color;
	lineGlow: paper.Color;
	nodeGlow: paper.Color;
	nodeGlowActive: paper.Color;
	now: paper.Color;
	fillAlpha: number;
}

interface ReferenceLabels {
	time: paper.PointText;
	temperature: paper.PointText;
}

export const Graph = ({
	data,
	onChange,
	now,
	theme = "dark",
	label,
}: GraphProps) => {
	const { paper } = usePaper();
	// Latest props for the paper.js handlers, which are bound once per scene.
	const dataRef = useRef(data);
	dataRef.current = data;
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;

	const graphRef = useRef<paper.Path | null>(null);
	const lineRef = useRef<paper.Path | null>(null);
	const nodeItemsRef = useRef<paper.Path[]>([]);
	const nodesGroupRef = useRef<paper.Group | null>(null);
	const xAxisRef = useRef<paper.Path | null>(null);
	const referenceLinesRef = useRef<paper.Group | null>(null);
	const referenceLabelsRef = useRef<ReferenceLabels[]>([]);
	const allElementsRef = useRef<paper.Group | null>(null);
	const nowGroupRef = useRef<paper.Group | null>(null);
	const paletteRef = useRef<Palette | null>(null);
	const curveSegmentsRef = useRef<paper.Segment[]>([]);
	const scaleRef = useRef<{ x: number; y: number }>({ x: 1, y: 1 });
	// Set when a structural/drag change drives an onChange so the controlled
	// re-render doesn't replay the load tween.
	const skipTweenRef = useRef(false);
	const dragStateRef = useRef<{ start: paper.Point; moved: boolean } | null>(
		null,
	);
	const tweenRef = useRef<paper.Tween | null>(null);
	const sceneDataRef = useRef(data);

	const stopTween = () => {
		const tween = tweenRef.current;
		if (tween) {
			tween.stop();
			tween.onUpdate = null;
			tweenRef.current = null;
		}
	};

	const buildPalette = (): Palette =>
		theme === "light"
			? {
					grid: new paper.Color(0, 0, 0, 0.1),
					axis: new paper.Color(0, 0, 0, 0.22),
					axisLabel: new paper.Color(0, 0, 0, 0.45),
					timeLabel: new paper.Color(0, 0, 0, 0.55),
					tempLabel: new paper.Color(0, 0, 0, 0.85),
					nodeFill: new paper.Color(1, 1, 1, 1),
					nodeStroke: new paper.Color(0, 0, 0, 0.5),
					lineGlow: new paper.Color(0, 0, 0, 0.18),
					nodeGlow: new paper.Color(0, 0, 0, 0.22),
					nodeGlowActive: new paper.Color(0, 0, 0, 0.5),
					now: new paper.Color(0.0, 0.42, 0.85),
					fillAlpha: 0.5,
				}
			: {
					grid: new paper.Color(1, 1, 1, 0.08),
					axis: new paper.Color(1, 1, 1, 0.18),
					axisLabel: new paper.Color(1, 1, 1, 0.4),
					timeLabel: new paper.Color(1, 1, 1, 0.45),
					tempLabel: new paper.Color(1, 1, 1, 0.92),
					nodeFill: new paper.Color(1, 1, 1, 0.97),
					nodeStroke: new paper.Color(0, 0, 0, 0.35),
					lineGlow: new paper.Color(1, 1, 1, 0.25),
					nodeGlow: new paper.Color(1, 1, 1, 0.45),
					nodeGlowActive: new paper.Color(1, 1, 1, 0.85),
					now: new paper.Color(0.55, 0.85, 1.0),
					fillAlpha: 0.45,
				};

	// Scale the whole scene from the authored 400×300 space to the canvas size.
	const rescale = (size: paper.Size) => {
		if (!allElementsRef.current || size.width <= 0 || size.height <= 0) return;
		const newXScale = size.width / SCENE_WIDTH;
		const newYScale = size.height / SCENE_HEIGHT;
		allElementsRef.current.scale(
			newXScale / scaleRef.current.x,
			newYScale / scaleRef.current.y,
			[0, 0],
		);
		scaleRef.current = { x: newXScale, y: newYScale };
	};

	const placeCurve = (schedule: Schedule) => {
		const positions = getXPositions(schedule.length);
		const { x, y } = scaleRef.current;
		schedule.forEach(([, temperature], i) => {
			curveSegmentsRef.current[i].point.set(
				positions[i] * x,
				temperatureToY(temperature) * y,
			);
		});
		refreshGraph();
	};

	// Position of a wall-clock time on the (unscaled) x-axis, interpolated within
	// whichever pair of schedule points brackets it. Returns null when the time
	// falls outside the scheduled window.
	const timeToFractionalX = (time: Time): number | null => {
		const current = dataRef.current;
		if (current.length < 2) return null;
		const positions = getXPositions(current.length);
		const minutes = current.map(([t]) => nightMinutes(t));
		const target = nightMinutes(time);
		if (target < minutes[0] || target > minutes[minutes.length - 1])
			return null;
		for (let i = 0; i < minutes.length - 1; i++) {
			if (target >= minutes[i] && target <= minutes[i + 1]) {
				const span = minutes[i + 1] - minutes[i];
				const frac = span === 0 ? 0 : (target - minutes[i]) / span;
				return positions[i] + frac * (positions[i + 1] - positions[i]);
			}
		}
		return null;
	};

	// Re-derive everything that follows the curve: smoothing, gradients, the top
	// line, the handles and the per-point labels.
	const refreshGraph = () => {
		paper.activate();
		const graph = graphRef.current;
		const xAxis = xAxisRef.current;
		const referenceLines = referenceLinesRef.current;
		if (!graph || !xAxis || !referenceLines) return;

		const curveSegments = curveSegmentsRef.current;
		const fillAlpha = paletteRef.current?.fillAlpha ?? 0.45;
		const scaleY = scaleRef.current.y;

		// Smoothen
		for (let i = 0; i < graph.segments.length; i++) {
			if (i > 0 && i < curveSegments.length - 1) {
				graph.segments[i].smooth({ type: "catmull-rom" });
			} else {
				graph.segments[i].clearHandles();
			}
		}

		if (curveSegments.length === 0) {
			return;
		}

		// Build two matching horizontal gradients from the per-point temperature:
		// a soft translucent one for the area fill and a crisp opaque one for the
		// top line. Warm hues sit where the curve is high, cool hues where it dips.
		const fillStops: paper.GradientStop[] = [];
		const lineStops: paper.GradientStop[] = [];
		const xStart = curveSegments[0].point.x;
		const xEnd = curveSegments[curveSegments.length - 1].point.x;
		const xRange = xEnd - xStart || 1;

		const hot = new paper.Color(1.0, 0.45, 0.22); // coral – warmest
		const neutral = new paper.Color(0.62, 0.36, 0.95); // violet – mid
		const cold = new paper.Color(0.2, 0.55, 1.0); // azure – coolest

		for (const segment of curveSegments) {
			const point = segment.point;
			const t = Math.max(0, Math.min(1, point.y / (GRADIENT_COLD_Y * scaleY)));

			let r: number, g: number, b: number, f: number;

			if (t < 0.5) {
				f = t / 0.5;
				r = hot.red + (neutral.red - hot.red) * f;
				g = hot.green + (neutral.green - hot.green) * f;
				b = hot.blue + (neutral.blue - hot.blue) * f;
			} else {
				f = (t - 0.5) / 0.5;
				r = neutral.red + (cold.red - neutral.red) * f;
				g = neutral.green + (cold.green - neutral.green) * f;
				b = neutral.blue + (cold.blue - neutral.blue) * f;
			}

			const offset = (point.x - xStart) / xRange;
			fillStops.push(
				new paper.GradientStop(new paper.Color(r, g, b, fillAlpha), offset),
			);
			lineStops.push(
				new paper.GradientStop(new paper.Color(r, g, b, 1), offset),
			);
		}

		const fillGradient = new paper.Gradient();
		fillGradient.stops = fillStops;
		graph.fillColor = new paper.Color(fillGradient, [xStart, 0], [xEnd, 0]);

		const line = lineRef.current;
		if (line && lineStops.length > 1) {
			const lineGradient = new paper.Gradient();
			lineGradient.stops = lineStops;
			line.strokeColor = new paper.Color(lineGradient, [xStart, 0], [xEnd, 0]);
		}

		referenceLines.sendToBack();
		xAxis.bringToFront();

		// Glue the crisp top line and the node handles to the (smoothed) curve.
		if (line) {
			for (let i = 0; i < line.segments.length; i++) {
				const src = graph.segments[i];
				line.segments[i].point = src.point.clone();
				line.segments[i].handleIn = src.handleIn.clone();
				line.segments[i].handleOut = src.handleOut.clone();
			}
			line.bringToFront();
		}
		for (let i = 0; i < nodeItemsRef.current.length; i++) {
			nodeItemsRef.current[i].position = graph.segments[i].point.clone();
		}
		nodesGroupRef.current?.bringToFront();
		nowGroupRef.current?.bringToFront();

		// Per-point readouts: the temperature above, the time below.
		const labels = referenceLabelsRef.current;
		const current = dataRef.current;
		curveSegments.forEach((segment, index) => {
			const label = labels[index];
			if (!label) return;
			label.temperature.content = formatTemperature(
				yToTemperature(segment.point.y / scaleY),
			);
			if (current[index]) {
				label.time.content = current[index][0];
			}
		});
	};

	// Visually emphasise whichever handle is being dragged.
	const setActiveNode = (activeIndex: number) => {
		nodeItemsRef.current.forEach((node, i) => {
			const active = i === activeIndex;
			node.shadowBlur = active ? 16 : 6;
			const palette = paletteRef.current;
			if (palette)
				node.shadowColor = active ? palette.nodeGlowActive : palette.nodeGlow;
		});
	};

	// Build (or rebuild) the whole scene. Re-runs on theme change; the handlers
	// read the latest `data`/`onChange` through refs, so they never go stale.
	useEffect(() => {
		// Clean up existing objects
		if (allElementsRef.current) {
			allElementsRef.current.remove();
		}
		nowGroupRef.current = null;

		const palette = buildPalette();
		paletteRef.current = palette;
		scaleRef.current = { x: 1, y: 1 };

		paper.activate();
		const initial = dataRef.current;
		sceneDataRef.current = initial;
		const xPositions = getXPositions(initial.length);

		// The filled area: the curve plus a baseline back along the axis.
		const graphSegments: [number, number][] = initial.map(
			([, temperature], i) => [xPositions[i], temperatureToY(temperature)],
		);
		graphSegments.push([xPositions[xPositions.length - 1], AXIS_BOTTOM_Y]);
		graphSegments.push([xPositions[0], AXIS_BOTTOM_Y]);

		const graph = new paper.Path({
			segments: graphSegments,
			closed: true,
		});
		graphRef.current = graph;
		curveSegmentsRef.current = graph.segments.slice(0, xPositions.length);

		// Crisp top line drawn over the translucent fill. It's an open path with no
		// baseline; refreshGraph keeps its points/handles synced to the curve.
		const line = new paper.Path({
			segments: initial.map(([, temperature], i) => [
				xPositions[i],
				temperatureToY(temperature),
			]),
			strokeWidth: 3,
			strokeCap: "round",
			strokeJoin: "round",
		});
		line.shadowColor = palette.lineGlow;
		line.shadowBlur = 8;
		lineRef.current = line;

		// Visible draggable handles so it's obvious the curve can be dragged.
		const nodeItems = initial.map(([, temperature], i) => {
			const node = new paper.Path.Circle({
				center: [xPositions[i], temperatureToY(temperature)],
				radius: 5,
			});
			node.fillColor = palette.nodeFill;
			node.strokeColor = palette.nodeStroke;
			node.strokeWidth = 1.5;
			node.shadowColor = palette.nodeGlow;
			node.shadowBlur = 6;
			return node;
		});
		nodeItemsRef.current = nodeItems;
		const nodesGroup = new paper.Group(nodeItems);
		nodesGroupRef.current = nodesGroup;

		const xAxis = new paper.Path({
			segments: [
				[xPositions[0], AXIS_BOTTOM_Y],
				[xPositions[xPositions.length - 1], AXIS_BOTTOM_Y],
			],
			strokeColor: palette.axis,
			strokeWidth: 1,
		});
		xAxisRef.current = xAxis;

		// One dashed reference line per point, with its readouts (the contents
		// are filled in by refreshGraph).
		const referenceLabels: ReferenceLabels[] = [];
		const referenceLineElements = xPositions.map((x) => {
			const referenceLine = new paper.Path({
				segments: [
					[x, AXIS_TOP_Y - 10],
					[x, AXIS_BOTTOM_Y + 3],
				],
				strokeColor: palette.grid,
				strokeWidth: 1,
				strokeJoin: "round",
				strokeCap: "round",
				dashArray: [2, 6],
			});
			const temperature = new paper.PointText({
				point: [x, AXIS_TOP_Y - 18],
				content: "",
				fillColor: palette.tempLabel,
				fontSize: 11,
				fontWeight: "600",
				justification: "center",
			});
			const time = new paper.PointText({
				point: [x, AXIS_BOTTOM_Y + 17],
				content: "",
				fillColor: palette.timeLabel,
				fontSize: 10,
				justification: "center",
			});
			referenceLabels.push({ time, temperature });
			return new paper.Group([referenceLine, time, temperature]);
		});
		referenceLabelsRef.current = referenceLabels;
		const referenceLines = new paper.Group(referenceLineElements);
		referenceLinesRef.current = referenceLines;

		// Horizontal gridlines with temperature labels, so the empty part of the
		// plot reads as a scale rather than as a void.
		const gridElements = GRID_TEMPERATURES.map((temperature) => {
			const y = temperatureToY(temperature);
			const gridLine = new paper.Path({
				segments: [
					[AXIS_LEFT_X, y],
					[AXIS_RIGHT_X, y],
				],
				strokeColor: palette.grid,
				strokeWidth: 1,
			});
			const gridLabel = new paper.PointText({
				// Nudged down so the label centres on its line.
				point: [AXIS_LEFT_X - 6, y + 3.5],
				content: `${temperature}`,
				justification: "right",
				fillColor: palette.axisLabel,
				fontSize: 10,
			});
			return new paper.Group([gridLine, gridLabel]);
		});
		const grid = new paper.Group(gridElements);

		// Group all elements (back-to-front; refreshGraph re-asserts z-order)
		const allElements = new paper.Group([
			grid,
			referenceLines,
			graph,
			line,
			xAxis,
			nodesGroup,
		]);
		allElementsRef.current = allElements;

		const onMouseDown = (event: paper.MouseEvent) => {
			if (tweenRef.current) {
				stopTween();
				placeCurve(dataRef.current);
			}
			dragStateRef.current = { start: event.point.clone(), moved: false };
		};

		// Drag anywhere: the handle nearest to the cursor's x follows its y.
		const onMouseDrag = (event: paper.MouseEvent) => {
			const curveSegments = curveSegmentsRef.current;
			const drag = dragStateRef.current;
			if (!drag || curveSegments.length === 0) return;
			if (!drag.moved && event.point.getDistance(drag.start) <= TAP_DISTANCE)
				return;
			const scaleY = scaleRef.current.y;

			const index = nearestIndex(
				curveSegments.map((segment) => segment.point.x),
				event.point.x,
			);
			drag.moved = true;
			setActiveNode(index);

			// Clamp to the displayed range and snap to 0.5°C steps.
			const temperature = snapTemperature(
				clampTemperature(yToTemperature(event.point.y / scaleY)),
			);
			curveSegments[index].point.y = temperatureToY(temperature) * scaleY;
			refreshGraph();
		};

		const onMouseUp = () => {
			const drag = dragStateRef.current;
			const onChange = onChangeRef.current;
			dragStateRef.current = null;
			setActiveNode(-1);

			if (drag?.moved && onChange) {
				const scaleY = scaleRef.current.y;
				const updatedData: Schedule = dataRef.current.map(([time], i) => [
					time,
					roundTemperature(
						yToTemperature(curveSegmentsRef.current[i].point.y / scaleY),
					),
				]);
				skipTweenRef.current = true;
				onChange(updatedData);
			}
		};

		const editPoint = (point: paper.Point) => {
			const onChange = onChangeRef.current;
			const current = dataRef.current;
			if (!onChange || current.length === 0) return;
			const { x: scaleX, y: scaleY } = scaleRef.current;
			const ux = point.x / scaleX;
			const uy = point.y / scaleY;
			const segments = curveSegmentsRef.current;
			const hit = segments.findIndex(
				({ point: handle }) =>
					Math.hypot(handle.x / scaleX - ux, handle.y / scaleY - uy) <=
					REMOVE_HIT_DISTANCE,
			);

			if (hit !== -1) {
				if (current.length > MIN_POINTS) {
					onChange(current.filter((_, i) => i !== hit));
				}
				return;
			}

			if (current.length >= MAX_POINTS) return;
			const positions = getXPositions(current.length);
			const next = positions.findIndex((x) => x > ux);
			if (next <= 0 || ux <= positions[0]) return;
			const previousMinute = nightMinutes(current[next - 1][0]);
			const nextMinute = nightMinutes(current[next][0]);
			if (nextMinute - previousMinute <= 1) return;
			const time = minutesToTime((previousMinute + nextMinute) / 2);
			if (current.some(([existing]) => existing === time)) return;

			const temperature = snapTemperature(clampTemperature(yToTemperature(uy)));
			onChange([
				...current.slice(0, next),
				[time, temperature],
				...current.slice(next),
			]);
		};

		const view = paper.view;
		const canvas = view.element;
		const editAtEvent = (event: MouseEvent) => {
			const bounds = canvas.getBoundingClientRect();
			editPoint(
				view.viewToProject([
					event.clientX - bounds.left,
					event.clientY - bounds.top,
				]),
			);
		};

		let contact: TouchPoint | null = null;
		let lastTap: TouchPoint | null = null;
		let lastTouchEdit = -Infinity;
		const onPointerDown = (event: PointerEvent) => {
			if (event.pointerType !== "touch") return;
			if (event.isPrimary) {
				contact = touchPoint(event);
			} else {
				contact = lastTap = null;
			}
		};
		const onPointerMove = (event: PointerEvent) => {
			if (
				contact?.id === event.pointerId &&
				touchDistance(contact, touchPoint(event)) > TAP_DISTANCE
			) {
				contact = lastTap = null;
			}
		};
		const onPointerCancel = () => {
			contact = lastTap = null;
			dragStateRef.current = null;
			setActiveNode(-1);
			placeCurve(dataRef.current);
		};
		const onPointerUp = (event: PointerEvent) => {
			if (contact?.id !== event.pointerId) return;
			const tap = touchPoint(event);
			const isTap =
				tap.time - contact.time <= DOUBLE_TAP_MS &&
				touchDistance(contact, tap) <= TAP_DISTANCE;
			contact = null;
			if (!isTap) {
				lastTap = null;
			} else if (
				lastTap &&
				tap.time - lastTap.time <= DOUBLE_TAP_MS &&
				touchDistance(lastTap, tap) <= DOUBLE_TAP_DISTANCE
			) {
				lastTap = null;
				lastTouchEdit = tap.time;
				editAtEvent(event);
			} else {
				lastTap = tap;
			}
		};
		const onMouseDoubleClick = (event: MouseEvent) => {
			if (event.timeStamp - lastTouchEdit > DOUBLE_TAP_MS) editAtEvent(event);
		};

		const onResize = (event: { size: paper.Size }) => {
			if (tweenRef.current) {
				stopTween();
				placeCurve(dataRef.current);
			}
			rescale(event.size);
			refreshGraph();
		};

		view.onMouseDown = onMouseDown;
		view.onMouseDrag = onMouseDrag;
		view.onMouseUp = onMouseUp;
		view.onResize = onResize;
		canvas.addEventListener("dblclick", onMouseDoubleClick);
		canvas.addEventListener("pointerdown", onPointerDown);
		canvas.addEventListener("pointermove", onPointerMove);
		canvas.addEventListener("pointerup", onPointerUp);
		canvas.addEventListener("pointercancel", onPointerCancel);

		rescale(view.size);
		refreshGraph();

		return () => {
			stopTween();
			dragStateRef.current = null;
			view.onMouseDown = null;
			view.onMouseDrag = null;
			view.onMouseUp = null;
			view.onResize = null;
			canvas.removeEventListener("dblclick", onMouseDoubleClick);
			canvas.removeEventListener("pointerdown", onPointerDown);
			canvas.removeEventListener("pointermove", onPointerMove);
			canvas.removeEventListener("pointerup", onPointerUp);
			canvas.removeEventListener("pointercancel", onPointerCancel);
			allElements.remove();
		};
	}, [paper, theme]);

	// The initial curve is already drawn by the scene setup.
	useEffect(() => {
		const graph = graphRef.current;
		if (
			!graph ||
			data === sceneDataRef.current ||
			data.length !== curveSegmentsRef.current.length
		)
			return;
		sceneDataRef.current = data;
		stopTween();

		const jump =
			skipTweenRef.current ||
			dragStateRef.current ||
			matchMedia("(prefers-reduced-motion: reduce)").matches;
		skipTweenRef.current = false;
		dragStateRef.current = null;
		if (jump) {
			setActiveNode(-1);
			placeCurve(data);
			return;
		}

		const tweenTo: Record<string, number> = {};
		const positions = getXPositions(data.length);
		data.forEach(([, temperature], i) => {
			tweenTo[`segments[${i}].point.x`] = positions[i] * scaleRef.current.x;
			tweenTo[`segments[${i}].point.y`] =
				temperatureToY(temperature) * scaleRef.current.y;
		});

		const tween = graph.tween(tweenTo, {
			duration: 1000,
			easing: "easeOutCubic",
			start: false,
		});
		tween.onUpdate = refreshGraph;
		tween.then(() => {
			if (tweenRef.current === tween) tweenRef.current = null;
		});
		tweenRef.current = tween;
		tween.start();
		return stopTween;
	}, [data]);

	// Describe the schedule for assistive technology; the canvas itself is
	// opaque to screen readers.
	useEffect(() => {
		const element = paper.view?.element;
		if (!element) return;
		const points = data
			.map(([time, temperature]) => `${time} ${formatTemperature(temperature)}`)
			.join(", ");
		const subject = label
			? `${label} temperature schedule`
			: "Temperature schedule";
		element.setAttribute("aria-label", `${subject}: ${points}`);
	}, [paper, data, label]);

	// Live "now" indicator: a vertical marker at the current time with the pod's
	// current temperature. Redrawn when the reading, the schedule's times, the
	// theme, or the paper scope change.
	const timesKey = data.map(([time]) => time).join(",");
	useEffect(() => {
		nowGroupRef.current?.remove();
		nowGroupRef.current = null;

		const palette = paletteRef.current;
		const parent = allElementsRef.current;
		if (!now || !palette || !parent) return;

		const fx = timeToFractionalX(now.time);
		if (fx === null) return;

		// The axis only spans the sleeping range: pin the marker to its edge but
		// label the real reading.
		paper.activate();
		const y = temperatureToY(now.temperature);
		const accent = palette.now;

		const lineColor = accent.clone();
		lineColor.alpha = 0.6;
		const verticalLine = new paper.Path({
			segments: [
				[fx, AXIS_TOP_Y - 8],
				[fx, AXIS_BOTTOM_Y + 3],
			],
			strokeColor: lineColor,
			strokeWidth: 1.5,
			dashArray: [3, 4],
		});

		const marker = new paper.Path.Circle({ center: [fx, y], radius: 4.5 });
		marker.fillColor = accent;
		marker.shadowColor = accent;
		marker.shadowBlur = 10;

		// Label sits just above its marker so it never collides with the per-point
		// readouts along the top edge.
		const labelPoint = new paper.PointText({
			point: [fx, Math.max(AXIS_TOP_Y - 6, y - 12)],
			content: `now ${formatTemperature(now.temperature)}`,
			fillColor: accent,
			fontSize: 10,
			fontWeight: "600",
			justification: fx < 60 ? "left" : fx > 340 ? "right" : "center",
		});

		const nowGroup = new paper.Group([verticalLine, marker, labelPoint]);
		// Items are authored in unscaled (400×300) space; bring them into the
		// already-scaled coordinate system the rest of allElements lives in.
		nowGroup.scale(scaleRef.current.x, scaleRef.current.y, [0, 0]);
		parent.addChild(nowGroup);
		nowGroup.bringToFront();
		nowGroupRef.current = nowGroup;

		return () => {
			nowGroupRef.current?.remove();
			nowGroupRef.current = null;
		};
	}, [paper, theme, now?.time, now?.temperature, timesKey]);

	return null;
};
