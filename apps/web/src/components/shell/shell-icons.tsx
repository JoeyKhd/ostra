import {
  AppWindowIcon,
  BellIcon,
  BlocksIcon,
  BookOpenIcon,
  BoxIcon,
  Building2Icon,
  ChartNoAxesColumnIcon,
  CircleUserRoundIcon,
  ContainerIcon,
  CpuIcon,
  FolderIcon,
  GitPullRequestIcon,
  HardDriveIcon,
  HouseIcon,
  InboxIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareIcon,
  MonitorSmartphoneIcon,
  ScrollTextIcon,
  ServerIcon,
  SettingsIcon,
  ShieldQuestionIcon,
  SlidersHorizontalIcon,
  SquareKanbanIcon,
  TicketIcon,
  UserIcon,
  UsersIcon,
  VideoIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { ClaudeMark } from "@/components/claude/claude-mark";

import type { ShellIcon } from "./places";

/** Each icon the shell names (`places.ts`), as its Lucide component; `claude` is Claude's mark in one colour. */
const icons: Readonly<Record<Exclude<ShellIcon, "claude">, LucideIcon>> = {
  house: HouseIcon,
  bell: BellIcon,
  folder: FolderIcon,
  "building-2": Building2Icon,
  settings: SettingsIcon,
  "layout-dashboard": LayoutDashboardIcon,
  "square-kanban": SquareKanbanIcon,
  "list-checks": ListChecksIcon,
  "shield-question": ShieldQuestionIcon,
  inbox: InboxIcon,
  box: BoxIcon,
  zap: ZapIcon,
  "book-open": BookOpenIcon,
  "chart-no-axes-column": ChartNoAxesColumnIcon,
  wallet: WalletIcon,
  server: ServerIcon,
  container: ContainerIcon,
  "sliders-horizontal": SlidersHorizontalIcon,
  cpu: CpuIcon,
  "git-pull-request": GitPullRequestIcon,
  ticket: TicketIcon,
  users: UsersIcon,
  "scroll-text": ScrollTextIcon,
  "circle-user-round": CircleUserRoundIcon,
  "hard-drive": HardDriveIcon,
  mail: MailIcon,
  "message-square": MessageSquareIcon,
  user: UserIcon,
  "monitor-smartphone": MonitorSmartphoneIcon,
  blocks: BlocksIcon,
  "app-window": AppWindowIcon,
  video: VideoIcon,
};

export const ShellIconView = ({ name, className }: { readonly name: ShellIcon; readonly className?: string }) => {
  if (name === "claude") return <ClaudeMark mono {...(className === undefined ? {} : { className })} />;
  const Icon = icons[name];
  return <Icon aria-hidden {...(className === undefined ? {} : { className })} />;
};
