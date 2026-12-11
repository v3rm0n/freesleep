import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { Side } from "../server/eightsleep_api/model/index.ts";
import { Graph, type NowMarker } from "./Graph.tsx";
import PaperProvider from "./Paper.tsx";
import { matchingPreset, PRESETS, temperatureRange } from "./presets.ts";
import {
	editableTimes,
	formatTemperature,
	GRAPH_MAX_TEMPERATURE,
	GRAPH_MIN_TEMPERATURE,
	MIN_POINTS,
	nextPoint,
	type Schedule,
	type Temperature,
} from "./schedule_points.ts";
import type { Theme } from "./theme.ts";

export const SIDES: readonly Side[] = ["left", "right"];

export const SIDE_LABELS: Record<Side, string> = {
	left: "Left",
	right: "Right",
};

interface SideToggleProps {
	side: Side;
	onChange: (side: Side) => void;
}

/** Segmented control picking the side of the bed being edited. */
export const SideToggle = ({ side, onChange }: SideToggleProps) => (
	<fieldset class="segmented">
		<legend class="visually-hidden">Side of the bed</legend>
		{SIDES.map((candidate) => (
			<button
				key={candidate}
				type="button"
				aria-pressed={side === candidate}
				onClick={() => onChange(candidate)}
			>
				{SIDE_LABELS[candidate]}
			</button>
		))}
	</fieldset>
);

interface LiveReadingProps {
	/** Whether the pod is running on this side. */
	active: boolean;
	current: Temperature;
	target: Temperature;
	online?: boolean;
}

/** The pod's live reading for the selected side. */
export const LiveReading = ({
	active,
	current,
	target,
	online = true,
}: LiveReadingProps) => (
	<span class="live" role="status">
		<span
			class={online && active ? "live-dot" : "live-dot live-dot--off"}
			aria-hidden="true"
		/>
		{online ? (
			active ? (
				<span>
					Pod at <strong>{formatTemperature(current)}</strong> · target{" "}
					{formatTemperature(target)}
				</span>
			) : (
				<span>
					Pod off · <strong>{formatTemperature(current)}</strong>
				</span>
			)
		) : (
			<span>Pod offline</span>
		)}
	</span>
);

interface PresetsProps {
	data: Schedule;
	onChange: (data: Schedule) => void;
}

/**
 * One-click starting curves. The preset the schedule still matches shows as
 * pressed; dragging a handle afterwards releases it.
 */
const Presets = ({ data, onChange }: PresetsProps) => {
	const active = matchingPreset(data);
	return (
		<fieldset class="presets">
			<legend class="visually-hidden">Presets</legend>
			<span class="presets-label" aria-hidden="true">
				Presets
			</span>
			{PRESETS.map((preset) => {
				const { min, max } = temperatureRange(preset.schedule);
				return (
					<button
						key={preset.id}
						type="button"
						class="preset"
						aria-pressed={active?.id === preset.id}
						title={preset.description}
						onClick={() => onChange(preset.schedule)}
					>
						<span class="preset-name">{preset.name}</span>{" "}
						<span class="preset-range">
							{min}–{formatTemperature(max)}
						</span>
					</button>
				);
			})}
		</fieldset>
	);
};

const TEMPERATURE_OPTIONS = Array.from(
	{ length: (GRAPH_MAX_TEMPERATURE - GRAPH_MIN_TEMPERATURE) * 2 + 1 },
	(_, index) => GRAPH_MIN_TEMPERATURE + index / 2,
);

interface PointEditorProps {
	data: Schedule;
	onChange: (data: Schedule) => void;
}

const PointEditor = ({ data, onChange }: PointEditorProps) => {
	const [selected, setSelected] = useState(0);
	const index = Math.min(selected, data.length - 1);
	const [time, temperature] = data[index];
	const temperatures = [...new Set([...TEMPERATURE_OPTIONS, temperature])].sort(
		(a, b) => a - b,
	);
	const insertion = nextPoint(data);
	const canRemove = data.length > MIN_POINTS;

	const updatePoint = (point: Schedule[number]) =>
		onChange(data.map((current, i) => (i === index ? point : current)));

	const addPoint = () => {
		if (!insertion) return;
		const updated = [...data];
		updated.splice(insertion.index, 0, insertion.point);
		setSelected(insertion.index);
		onChange(updated);
	};

	const removePoint = () => {
		if (!canRemove) return;
		setSelected(Math.min(index, data.length - 2));
		onChange(data.filter((_, i) => i !== index));
	};

	return (
		<>
			<div class="point-fields">
				<label>
					Point
					<select
						value={index}
						onChange={(event) => setSelected(Number(event.currentTarget.value))}
					>
						{data.map(([time], i) => {
							const label =
								i === 0
									? "Start"
									: i === data.length - 1
										? "End"
										: `Point ${i + 1}`;
							return (
								<option key={i} value={i}>
									{label} · {time}
								</option>
							);
						})}
					</select>
				</label>
				<label>
					Time
					<select
						value={time}
						onChange={(event) =>
							updatePoint([event.currentTarget.value, temperature])
						}
					>
						{editableTimes(data, index).map((option) => (
							<option key={option} value={option}>
								{option}
							</option>
						))}
					</select>
				</label>
				<label>
					Temperature
					<select
						value={temperature}
						onChange={(event) =>
							updatePoint([time, Number(event.currentTarget.value)])
						}
					>
						{temperatures.map((option) => (
							<option key={option} value={option}>
								{formatTemperature(option)}C
							</option>
						))}
					</select>
				</label>
			</div>
			<div class="point-actions">
				<button
					type="button"
					class="button"
					aria-disabled={!insertion}
					onClick={addPoint}
				>
					Add point
				</button>
				<button
					type="button"
					class="button"
					aria-disabled={!canRemove}
					onClick={removePoint}
				>
					Remove point
				</button>
			</div>
		</>
	);
};

interface SchedulePanelProps {
	side: Side;
	onSideChange?: (side: Side) => void;
	data: Schedule;
	onChange: (data: Schedule) => void;
	now?: NowMarker;
	theme: Theme;
	/** Status shown next to the side toggle (live reading, save state). */
	status?: ComponentChildren;
}

/** The graph with its toolbar and usage hint. */
export const SchedulePanel = ({
	side,
	onSideChange,
	data,
	onChange,
	now,
	theme,
	status,
}: SchedulePanelProps) => (
	<section class="panel" aria-label="Temperature schedule">
		<div class="toolbar">
			{onSideChange && <SideToggle side={side} onChange={onSideChange} />}
			{status && <div class="toolbar-status">{status}</div>}
		</div>
		<PaperProvider>
			<Graph
				data={data}
				onChange={onChange}
				now={now}
				theme={theme}
				label={onSideChange ? `${SIDE_LABELS[side]} side` : undefined}
				key={`${side}-${data.length}-graph`}
			/>
		</PaperProvider>
		<Presets data={data} onChange={onChange} />
		<details class="point-editor">
			<summary>Edit points</summary>
			<PointEditor key={side} data={data} onChange={onChange} />
		</details>
		<p class="hint">
			Choose Start or End in Edit points to change the night window. Drag a
			handle to change its temperature. <span class="nowrap">Double-click</span>{" "}
			or <span class="nowrap">double-tap</span> an empty spot to add a point, or
			a handle to remove it.
		</p>
	</section>
);
