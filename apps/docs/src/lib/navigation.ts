import { source } from "./source";

/** A page in the navigation. */
export type NavPage = { readonly title: string; readonly url: string };

/** An item rendered inside an open sidebar section: a page link, subgroup heading, or hairline divider. */
export type NavItem =
  | { readonly kind: "page"; readonly title: string; readonly url: string }
  | { readonly kind: "group"; readonly title: string }
  | { readonly kind: "divider" };

/** A section: a folder of `content/`, in `content/meta.json`'s order (ADR 0063's eight). */
export type NavSection = {
  readonly title: string;
  readonly description: string;
  readonly icon: string;
  readonly pages: readonly NavPage[];
  readonly items: readonly NavItem[];
};

const textOf = (node: unknown): string => (typeof node === "string" ? node : "");

const metaText = (data: unknown, key: "description" | "icon"): string => {
  if (typeof data !== "object" || data === null || !(key in data)) {
    return "";
  }
  const value: unknown = Object.entries(data).find(([name]) => name === key)?.[1];
  return typeof value === "string" ? value : "";
};

/**
 * Visual subgroup labels for `Using ostra` (whose `meta.json` holds plain page slugs so static export
 * checks stay strict). Injected right before the first page of each subgroup.
 */
const usingOstraGroups: Readonly<Record<string, string>> = {
  "/docs/using-ostra/tasks": "Tasks",
  "/docs/using-ostra/files": "Context and files",
  "/docs/using-ostra/the-running-app": "App and review",
  "/docs/using-ostra/automations": "Automation and team",
};

/** The navigation's tree, the one list the sidebar, the home's grid and previous/next read. */
export const navigation = (): NavSection[] =>
  source.pageTree.children.flatMap((node): NavSection[] => {
    if (node.type !== "folder") {
      return [];
    }
    const meta = source.getNodeMeta(node);
    const title = textOf(node.name);
    const pages: NavPage[] = [];
    const items: NavItem[] = [];

    for (const child of node.children) {
      if (child.type === "separator") {
        const label = textOf(child.name).trim();
        items.push(label === "" ? { kind: "divider" } : { kind: "group", title: label });
        continue;
      }
      if (child.type === "page") {
        const page: NavPage = { title: textOf(child.name), url: child.url };
        pages.push(page);
        if (title === "Using ostra") {
          const groupTitle = usingOstraGroups[child.url];
          if (groupTitle !== undefined) {
            items.push({ kind: "group", title: groupTitle });
          }
        }
        items.push({ kind: "page", title: page.title, url: page.url });
      }
    }

    return [
      {
        title,
        description: metaText(meta?.data, "description"),
        icon: metaText(meta?.data, "icon"),
        pages,
        items,
      },
    ];
  });

/** Every page in the navigation's order, with its section. */
export const flatPages = (): { readonly page: NavPage; readonly section: NavSection }[] =>
  navigation().flatMap((section) => section.pages.map((page) => ({ page, section })));

/** The section a URL belongs to. */
export const sectionOf = (url: string): NavSection | undefined => flatPages().find((entry) => entry.page.url === url)?.section;
