import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../components/client.ts";
import { Login, Unavailable } from "../components/Login.tsx";
import { DEFAULT_SCHEDULE } from "../components/presets.ts";
import { LiveReading, SchedulePanel } from "../components/SchedulePanel.tsx";
import { Notice, ThemeToggle, TopBar } from "../components/Shell.tsx";
import {
	clampTemperature,
	type Schedule,
} from "../components/schedule_points.ts";
import { useResolvedTheme } from "../components/theme.ts";
import type { Side } from "../server/eightsleep_api/model/index.ts";
import { wallClockSchedule, wallClockTime } from "../server/schedule.ts";
import type {
	CurrentState,
	ExpectedState,
	ExpectedStateSide,
} from "../server/state.ts";
import {
	heatingLevelToTemperature,
	temperatureToHeatingLevel,
} from "../server/temperature.ts";

type Schedules = Record<Side, Schedule>;

const DEFAULT_SCHEDULES: Schedules = {
	left: DEFAULT_SCHEDULE,
	right: DEFAULT_SCHEDULE,
};

type Session =
	| { status: "checking" }
	| { status: "signing-out" }
	| { status: "signed-out" }
	| { status: "unavailable" }
	| { status: "ready"; current: CurrentState };

type SaveStatus = "idle" | "saving" | "saved" | "error";

// How often the pod's live reading is refreshed while the page is visible.
const REFRESH_INTERVAL_MS = 60_000;
// How long the "Saved" confirmation stays visible.
const SAVED_NOTICE_MS = 2_000;

type ScheduleLoad =
	| { status: "loading" | "error" }
	| { status: "loaded"; schedules: Schedules };

const IDLE_SAVES: Record<Side, SaveStatus> = { left: "idle", right: "idle" };

const toSchedule = (
	{ levels }: ExpectedStateSide,
	timeZone: string,
): Schedule =>
	levels.length === 0
		? DEFAULT_SCHEDULE
		: wallClockSchedule(levels, timeZone).map(({ time, level }) => [
				time,
				clampTemperature(heatingLevelToTemperature(level)),
			]);

interface SaveIndicatorProps {
	status: SaveStatus;
	onRetry: () => void;
}

const SaveIndicator = ({ status, onRetry }: SaveIndicatorProps) => {
	if (status === "idle") {
		return null;
	}
	if (status === "error") {
		return (
			<span class="save-status save-status--error" role="alert">
				Couldn't save
				<button type="button" class="link-button" onClick={onRetry}>
					Retry
				</button>
			</span>
		);
	}
	return (
		<span class="save-status" role="status">
			{status === "saving" ? "Saving…" : "Saved"}
		</span>
	);
};

export default function App() {
	const [session, setSession] = useState<Session>({ status: "checking" });
	const [scheduleLoad, setScheduleLoad] = useState<ScheduleLoad>({
		status: "loading",
	});
	const [currentSide, setCurrentSide] = useState<Side>("left");
	const [theme, toggleTheme] = useResolvedTheme();
	const [saveStatus, setSaveStatus] = useState(IDLE_SAVES);
	const generation = useRef(0);
	const refreshSequence = useRef(0);
	const saveQueue = useRef<Partial<Record<Side, Promise<void>>>>({});

	const clearSession = (status: "signed-out" | "signing-out") => {
		generation.current++;
		saveQueue.current = {};
		setScheduleLoad({ status: "loading" });
		setSaveStatus(IDLE_SAVES);
		setSession({ status });
	};

	const refreshCurrentState = async () => {
		const epoch = generation.current;
		const sequence = ++refreshSequence.current;
		const isCurrent = () =>
			generation.current === epoch && refreshSequence.current === sequence;
		try {
			const response = await api.getState();
			if (!isCurrent()) return;
			if (response.status === 401) {
				clearSession("signed-out");
				return;
			}
			if (!response.ok) throw new Error(`Unexpected status ${response.status}`);

			const current = (await response.json()) as CurrentState;
			if (isCurrent()) setSession({ status: "ready", current });
		} catch (error) {
			if (!isCurrent()) return;
			console.error("Could not read the pod's state:", error);
			setSession((previous) =>
				previous.status === "ready" ? previous : { status: "unavailable" },
			);
		}
	};

	useEffect(() => {
		refreshCurrentState();
		return () => {
			generation.current++;
			saveQueue.current = {};
		};
	}, []);

	const isReady = session.status === "ready";
	useEffect(() => {
		if (!isReady) return;
		const epoch = generation.current;
		const refreshIfVisible = () => {
			if (
				generation.current === epoch &&
				document.visibilityState === "visible"
			) {
				refreshCurrentState();
			}
		};
		const interval = setInterval(refreshIfVisible, REFRESH_INTERVAL_MS);
		document.addEventListener("visibilitychange", refreshIfVisible);
		return () => {
			clearInterval(interval);
			document.removeEventListener("visibilitychange", refreshIfVisible);
		};
	}, [isReady]);

	const loadSchedules = async (timeZone: string) => {
		const epoch = generation.current;
		setScheduleLoad({ status: "loading" });
		try {
			const response = await api.getExpectedState();
			if (generation.current !== epoch) return;
			if (response.status === 401) {
				clearSession("signed-out");
				return;
			}
			if (!response.ok) throw new Error(`Unexpected status ${response.status}`);

			const result = (await response.json()) as ExpectedState | null;
			if (generation.current !== epoch) return;
			const schedules = result
				? {
						left: toSchedule(result.left, timeZone),
						right: toSchedule(result.right, timeZone),
					}
				: DEFAULT_SCHEDULES;
			setScheduleLoad({ status: "loaded", schedules });
		} catch (error) {
			if (generation.current !== epoch) return;
			console.error("Error loading the schedule:", error);
			setScheduleLoad({ status: "error" });
		}
	};

	useEffect(() => {
		if (session.status === "ready") loadSchedules(session.current.timeZone);
	}, [isReady]);

	const handleSignOut = async () => {
		clearSession("signing-out");
		try {
			const response = await api.logout();
			if (!response.ok && response.status !== 401) {
				console.error(`Failed to sign out (${response.status})`);
			}
		} catch (error) {
			console.error("Error during sign out:", error);
		} finally {
			setSession({ status: "signed-out" });
		}
	};

	const saveSchedule = (side: Side, data: Schedule) => {
		const epoch = generation.current;
		const previous = saveQueue.current[side] ?? Promise.resolve();
		setSaveStatus((state) => ({ ...state, [side]: "saving" }));

		// Serialize writes on each side and skip queued edits superseded before
		// their request starts. The other side has its own queue and status.
		const pending = previous.then(async () => {
			if (generation.current !== epoch || saveQueue.current[side] !== pending)
				return;
			const isLatest = () =>
				generation.current === epoch && saveQueue.current[side] === pending;
			try {
				const levels = data.map(([time, temperature]) => ({
					time,
					level: temperatureToHeatingLevel(temperature),
				}));
				const response = await api.setExpectedState(side, { levels });
				if (generation.current !== epoch) return;
				if (response.status === 401) {
					clearSession("signed-out");
					return;
				}
				if (!response.ok)
					throw new Error(`Unexpected status ${response.status}`);
				if (isLatest()) {
					setSaveStatus((state) => ({ ...state, [side]: "saved" }));
					setTimeout(() => {
						if (isLatest())
							setSaveStatus((state) => ({ ...state, [side]: "idle" }));
					}, SAVED_NOTICE_MS);
				}
			} catch (error) {
				if (!isLatest()) return;
				console.error(`Error saving the ${side} schedule:`, error);
				setSaveStatus((state) => ({ ...state, [side]: "error" }));
			}
		});
		saveQueue.current[side] = pending;
	};

	if (session.status === "checking" || session.status === "signing-out") {
		return (
			<div class="app">
				<TopBar />
				<Notice busy>
					<p>
						{session.status === "signing-out"
							? "Signing out…"
							: "Checking your session…"}
					</p>
				</Notice>
			</div>
		);
	}

	if (session.status === "signed-out") {
		return (
			<Login
				theme={theme}
				onToggleTheme={toggleTheme}
				onLoginSuccess={refreshCurrentState}
			/>
		);
	}

	if (session.status === "unavailable") {
		return (
			<Unavailable
				theme={theme}
				onToggleTheme={toggleTheme}
				onRetry={refreshCurrentState}
				onSignOut={handleSignOut}
			/>
		);
	}

	const { online, timeZone, soloSide } = session.current;
	const side = soloSide ?? currentSide;
	const sideState = session.current[side];
	const currentTemperature = sideState
		? heatingLevelToTemperature(sideState.currentLevel.level)
		: undefined;
	const nowMarker =
		online && currentTemperature !== undefined
			? {
					time: wallClockTime(new Date(), timeZone),
					temperature: currentTemperature,
				}
			: undefined;

	const handleScheduleChange = (data: Schedule) => {
		setScheduleLoad((previous) =>
			previous.status === "loaded"
				? {
						status: "loaded",
						schedules: { ...previous.schedules, [side]: data },
					}
				: previous,
		);
		saveSchedule(side, data);
	};

	return (
		<div class="app">
			<TopBar>
				<ThemeToggle theme={theme} onToggle={toggleTheme} />
				<button type="button" class="button" onClick={handleSignOut}>
					Sign out
				</button>
			</TopBar>
			{scheduleLoad.status === "loaded" ? (
				<main class="main">
					<SchedulePanel
						side={side}
						onSideChange={soloSide ? undefined : setCurrentSide}
						data={scheduleLoad.schedules[side]}
						onChange={handleScheduleChange}
						now={nowMarker}
						theme={theme}
						status={
							<>
								{(sideState || !online) && (
									<LiveReading
										active={sideState?.isHeating ?? false}
										online={online}
										current={currentTemperature ?? 0}
										target={
											sideState
												? heatingLevelToTemperature(sideState.targetLevel.level)
												: 0
										}
									/>
								)}
								<SaveIndicator
									status={saveStatus[side]}
									onRetry={() =>
										saveSchedule(side, scheduleLoad.schedules[side])
									}
								/>
							</>
						}
					/>
				</main>
			) : scheduleLoad.status === "error" ? (
				<Notice>
					<p>Couldn't load your schedules.</p>
					<button
						type="button"
						class="button"
						onClick={() => loadSchedules(timeZone)}
					>
						Try again
					</button>
				</Notice>
			) : (
				<Notice busy>
					<p>Loading your schedules…</p>
				</Notice>
			)}
		</div>
	);
}
