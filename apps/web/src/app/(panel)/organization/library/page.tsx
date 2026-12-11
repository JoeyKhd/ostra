import { redirect } from "next/navigation";

// Redirect target for `/api/oauth/mcp/callback` fallback URLs (`/organization/library?tab=connectors&error=...`).
const OrganizationLibraryRedirect = async ({ searchParams }: { readonly searchParams: Promise<Readonly<Record<string, string | string[] | undefined>>> }) => {
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") query.set(key, value);
    else if (Array.isArray(value) && value[0] !== undefined) query.set(key, value[0]);
  }
  const suffix = query.toString();
  redirect(suffix === "" ? "/organization/skills" : `/organization/skills?${suffix}`);
};

export default OrganizationLibraryRedirect;
