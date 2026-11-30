// Cloudflare Pages Function: GET /api/related?title=...&artist=...
import { onRequest as searchHandler } from "./search";

interface PagesContext { request: Request }

export async function onRequest(ctx: PagesContext): Promise<Response> {
  const u = new URL(ctx.request.url);
  const artist = (u.searchParams.get("artist") || "").trim();
  const title = (u.searchParams.get("title") || "").trim();
  const q = artist ? `${artist} similar songs` : `${title} mix`;
  const nextUrl = new URL(ctx.request.url);
  nextUrl.searchParams.set("q", q);
  nextUrl.searchParams.set("source", "youtube");
  return searchHandler({ request: new Request(nextUrl.toString(), { method: ctx.request.method }) });
}
