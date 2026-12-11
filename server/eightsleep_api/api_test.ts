import { assertEquals } from "@std/assert";
import {
	DeviceResponse,
	HeatingLevel,
	Temperature,
	UserResponse,
} from "./model/index.ts";

Deno.test("User schema matches the json fixture", async () => {
	const userJson = await Deno.readTextFile("./fixtures/user.json");
	const parsed = UserResponse.parse(JSON.parse(userJson));
	assertEquals(parsed.user.userId, "045409770b124a7f89ce006e0c000000");
});

Deno.test("Device schema matches the json fixture", async () => {
	const deviceJson = await Deno.readTextFile("./fixtures/device.json");
	const parsed = DeviceResponse.parse(JSON.parse(deviceJson));
	assertEquals(parsed.result.deviceId, "510043000750314d35323620");
});

Deno.test("Temperature schema matches the json fixture", async () => {
	const temperatureJson = await Deno.readTextFile(
		"./fixtures/temperature.json",
	);
	const parsed = Temperature.parse(JSON.parse(temperatureJson));
	assertEquals(parsed.scheduleType, "timeBased");
});

Deno.test("Device schema accepts Pod 2 missing phases, away users and encasement", async () => {
	const { result } = JSON.parse(
		await Deno.readTextFile("./fixtures/device.json"),
	);
	delete result.leftKelvin.phases;
	delete result.rightKelvin.phases;
	result.awaySides = {};
	result.encasementType = null;
	result.lastFirmwareUpdateStart = "2026-09-07T08:00:00+03:00";

	const { result: device } = DeviceResponse.parse({ result });
	assertEquals(device.leftKelvin?.active, false);
	assertEquals(device.rightKelvin?.currentActivity, "off");
	assertEquals(device.lastFirmwareUpdateStart, result.lastFirmwareUpdateStart);
});

Deno.test("Device schema accepts an unpaired side and optional device fields", () => {
	const result = {
		leftKelvin: { active: true, currentTargetLevel: 0 },
		rightUserId: null,
		rightKelvin: null,
	};
	assertEquals(DeviceResponse.parse({ result }).result, result);
});

Deno.test("User schema accepts solo devices", async () => {
	const input = JSON.parse(await Deno.readTextFile("./fixtures/user.json"));
	input.user.currentDevice.side = "solo";
	assertEquals(UserResponse.parse(input).user.currentDevice.side, "solo");
});

Deno.test("heating level accepts only integers between -100 and 100", () => {
	for (const level of [-100, 0, 100]) {
		assertEquals(HeatingLevel.parse(level), level);
	}
	for (const level of [-101, -10.5, 0.1, 101]) {
		assertEquals(HeatingLevel.safeParse(level).success, false);
	}
});
