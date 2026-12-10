-- 2026-12-10 (F-145, F-146; ADR 0069, amended; the maintainer: "on the skills tab, marketplace
-- should be on by default, and one should be able to install whatever he wants. now it keeps
-- saying SOURCE NOT ALLOWED."): the library installs from any source unless an organization admin
-- limits it to the sources on its list, and marketplace search is on by default.
--
-- Additive: a new enum, and a column with a default (`any`), so an older release never reads it.
-- The marketplace switch's default flips to on, and every existing organization's switch is turned
-- on too. Nothing is released yet, so no team's install is affected: the only organizations are the
-- test workspaces'. An organization admin can still turn search off, and
-- `OSTRA_MARKETPLACE_SEARCH=false` still keeps it off on the whole install.

-- CreateEnum
CREATE TYPE "LibrarySourceRule" AS ENUM ('any', 'listed');

-- AlterTable
ALTER TABLE "organization_setting" ADD COLUMN     "librarySourceRule" "LibrarySourceRule" NOT NULL DEFAULT 'any',
ALTER COLUMN "marketplaceSearch" SET DEFAULT true;

-- Not released yet: every organization's marketplace search is on, as a new organization's is.
UPDATE "organization_setting" SET "marketplaceSearch" = true WHERE "marketplaceSearch" = false;
