import { authenticate } from "../../server/auth.ts";
import { resolveAccessToken } from "../../server/eightsleep_api/access_token.ts";
import { EightSleepApiError } from "../../server/eightsleep_api/http.ts";
import { getCurrentState } from "../../server/state.ts";
import { define } from "../../utils.ts";

export const handler = define.handlers({
	async GET(ctx) {
		let token: Awaited<ReturnType<typeof authenticate>>;
		try {
			token = await authenticate(ctx.req);
		} catch (error) {
			console.error("Could not check the session:", error);
			return Response.json(
				{ message: "Could not check your session right now." },
				{ status: 500 },
			);
		}
		if (!token) {
			return new Response("Unauthorized", { status: 401 });
		}
		try {
			const state = await getCurrentState(await resolveAccessToken(token));
			return Response.json(state);
		} catch (error) {
			if (error instanceof EightSleepApiError && error.isAuthRejection) {
				return Response.json(
					{
						message: "Eight Sleep authorization expired. Please sign in again.",
					},
					{ status: 401 },
				);
			}
			console.error("Could not read the pod's state:", error);
			return Response.json(
				{ message: "Couldn't reach your pod right now." },
				{ status: 502 },
			);
		}
	},
});
