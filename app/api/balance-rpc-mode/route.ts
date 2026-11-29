import { getRpcGateway, getRpcUrls } from "@/lib/rpc-config";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { mode: getRpcGateway() || getRpcUrls() ? "server" : "public" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
