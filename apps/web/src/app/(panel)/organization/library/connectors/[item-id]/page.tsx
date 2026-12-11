import { notFound, redirect } from "next/navigation";

import { libraryItemIdSchema } from "@ostra/protocol";

// Redirect target for `/api/oauth/mcp/callback` success URLs (`/organization/library/connectors/<id>?connected=1`).
const OrganizationLibraryConnectorRedirect = async ({
  params,
  searchParams,
}: {
  readonly params: Promise<{ "item-id": string }>;
  readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}) => {
  const itemId = libraryItemIdSchema.safeParse((await params)["item-id"]);
  if (!itemId.success) notFound();
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") query.set(key, value);
    else if (Array.isArray(value) && value[0] !== undefined) query.set(key, value[0]);
  }
  const suffix = query.toString();
  redirect(suffix === "" ? `/organization/skills/${itemId.data}` : `/organization/skills/${itemId.data}?${suffix}`);
};

export default OrganizationLibraryConnectorRedirect;
