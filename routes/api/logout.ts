import { setCookie } from "@std/http/cookie";
import { authenticate, sessionCookie } from "../../server/auth.ts";
import { removeSession } from "../../server/session.ts";
import { define } from "../../utils.ts";

export const handler = define.handlers({
	async POST(ctx) {
		const token = await authenticate(ctx.req);
		if (token) {
			await removeSession(token);
		}
		const res = Response.json({ success: true });
		setCookie(res.headers, {
			...sessionCookie(ctx.url, ctx.req.headers),
			value: "",
			maxAge: 0,
		});
		return res;
	},
});
