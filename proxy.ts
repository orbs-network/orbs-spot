import { NextResponse } from "next/server";

export function proxy() {
  if (process.env.NEXT_PUBLIC_DEVELOPER_TOOLS === "false") {
    return new NextResponse(null, { status: 404 });
  }
  return NextResponse.next();
}

export const config = { matcher: ["/dev/:path*", "/developers/:path*"] };
