import type { DeployFiles } from "./image-checks.ts";
import { dockerfileOf } from "./images.ts";
import { imageNamespace, readRepoFile, releaseVersion, repoRoot } from "./repo.ts";

/** The deploy files as the repo has them, or as another checkout (`root`) has them, in a test. */
export const readDeployFiles = async (root: string = repoRoot): Promise<DeployFiles> => {
  const runner: unknown = JSON.parse(await readRepoFile("apps/runner/package.json", root));
  const runnerVersion: unknown = Reflect.get(Object(runner), "version");
  return {
    dockerfiles: {
      server: await readRepoFile(dockerfileOf("server"), root),
      runner: await readRepoFile(dockerfileOf("runner"), root),
      base: await readRepoFile(dockerfileOf("base"), root),
    },
    compose: await readRepoFile("deploy/compose.yaml", root),
    entrypoint: await readRepoFile("deploy/server-entrypoint.sh", root),
    releaseVersion: await releaseVersion(root),
    imageNamespace: await imageNamespace(root),
    runnerVersion: typeof runnerVersion === "string" ? runnerVersion : "",
    chromiumNotice: await readRepoFile("deploy/notices/chromium.json", root),
    pdfjsNotice: await readRepoFile("deploy/notices/pdfjs.json", root),
    // No file is no filter: every exclusion then shows as missing.
    dockerignore: await readRepoFile(".dockerignore", root).catch(() => ""),
  };
};
