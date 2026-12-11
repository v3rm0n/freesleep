import * as z from "zod/v4";
import { UserId } from "./auth.ts";

const KelvinSettings = z.object({
	level: z.number().nullish(),
	currentTargetLevel: z.number().nullish(),
	active: z.boolean().nullish(),
	currentActivity: z.string().nullish(),
});

// Only model fields FreeSleep uses or identifies the device by. Other fields
// vary across Pod generations and firmware versions.
export const Device = z.object({
	deviceId: z.string().nullish(),
	online: z.boolean().nullish(),
	timezone: z.string().nullish(),
	leftUserId: UserId.nullish(),
	leftHeatingLevel: z.number().nullish(),
	leftTargetHeatingLevel: z.number().nullish(),
	leftNowHeating: z.boolean().nullish(),
	leftKelvin: KelvinSettings.nullish(),
	rightUserId: UserId.nullish(),
	rightHeatingLevel: z.number().nullish(),
	rightTargetHeatingLevel: z.number().nullish(),
	rightNowHeating: z.boolean().nullish(),
	rightKelvin: KelvinSettings.nullish(),
	lastFirmwareUpdateStart: z.iso.datetime({ offset: true }).nullish(),
});

export const DeviceResponse = z.object({
	result: Device,
});

export type DeviceResponse = z.infer<typeof DeviceResponse>;

export type Device = z.infer<typeof Device>;
